import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { isIP } from "node:net";
import type { NextFunction, Request, Response } from "express";

export type DemoRole = "PRESCRIBER" | "PHARMACIST";
export interface DemoAuthConfig {
  nodeEnv: string | undefined;
  enabled: boolean;
  apiHost?: string;
  sessionSecret?: string | undefined;
  sessionTtlSeconds?: number;
  prescriberUsername?: string | undefined;
  prescriberPasswordHash?: string | undefined;
  pharmacistUsername?: string | undefined;
  pharmacistPasswordHash?: string | undefined;
}
export interface DemoIdentity {
  username: string;
  role: DemoRole;
  expiresAt: string;
  demo: true;
}
interface Session extends DemoIdentity {
  tokenHash: string;
  csrfToken: string;
}
const COOKIE_NAME = "medora_demo_session";
const DEFAULT_TTL_SECONDS = 8 * 60 * 60;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = { N: 1 << 14, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SCRYPT_HASH_PATTERN = /^scrypt\$[a-f0-9]{32,128}\$[a-f0-9]{128}$/i;

const scryptAsync = (password: string, salt: string, keyLength: number) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLength, SCRYPT_OPTIONS, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey as Buffer);
    });
  });

export function isLoopbackHost(host: string | undefined) {
  const normalized = host?.toLowerCase();
  return (
    normalized === "localhost" ||
    (normalized !== undefined &&
      isIP(normalized) === 6 &&
      normalized === "::1") ||
    (normalized !== undefined &&
      isIP(normalized) === 4 &&
      normalized.startsWith("127."))
  );
}

export async function hashDemoPassword(
  password: string,
  salt = randomBytes(16).toString("hex"),
) {
  const digest = await scryptAsync(password, salt, SCRYPT_KEY_LENGTH);
  return `scrypt$${salt}$${digest.toString("hex")}`;
}

export async function verifyDemoPassword(
  password: string,
  encoded: string,
): Promise<boolean> {
  const [algorithm, salt, digest, extra] = encoded.split("$");
  if (
    algorithm !== "scrypt" ||
    !salt ||
    !digest ||
    extra !== undefined ||
    !/^[a-f0-9]{32,128}$/i.test(salt) ||
    !/^[a-f0-9]{128}$/i.test(digest)
  )
    return false;
  try {
    const expected = Buffer.from(digest, "hex");
    const actual = await scryptAsync(password, salt, expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** In-memory sliding-window limiter, keyed independently by account and client. */
export class DemoLoginRateLimiter {
  private readonly accountAttempts = new Map<string, number[]>();
  private readonly clientAttempts = new Map<string, number[]>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly accountLimit = 5,
    private readonly clientLimit = 20,
  ) {}

  consume(account: string, client: string): number | null {
    const now = this.now();
    const accountKey = account;
    const clientKey = client || "unknown";
    const accountEvents = this.active(this.accountAttempts, accountKey, now);
    const clientEvents = this.active(this.clientAttempts, clientKey, now);
    if (
      accountEvents.length >= this.accountLimit ||
      clientEvents.length >= this.clientLimit
    ) {
      const retryAt = Math.min(
        accountEvents.length >= this.accountLimit
          ? accountEvents[0]! + this.windowMs
          : Number.POSITIVE_INFINITY,
        clientEvents.length >= this.clientLimit
          ? clientEvents[0]! + this.windowMs
          : Number.POSITIVE_INFINITY,
      );
      return Math.max(1, Math.ceil((retryAt - now) / 1000));
    }
    accountEvents.push(now);
    clientEvents.push(now);
    return null;
  }

  private active(buckets: Map<string, number[]>, key: string, now: number) {
    const events = (buckets.get(key) ?? []).filter(
      (timestamp) => now - timestamp < this.windowMs,
    );
    buckets.set(key, events);
    if (buckets.size > 1000) {
      for (const [bucketKey, timestamps] of buckets) {
        if (timestamps.length === 0) buckets.delete(bucketKey);
      }
    }
    return events;
  }
}

function parseCookies(header = "") {
  const cookies = new Map<string, string>();
  const seen = new Set<string>();
  for (const pair of header.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 1) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (seen.has(name)) {
      cookies.set(name, "");
      continue;
    }
    seen.add(name);
    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      /* malformed cookies are ignored */
      cookies.set(name, "");
    }
  }
  return cookies;
}

export class DemoAuthService {
  private readonly sessions = new Map<string, Session>();
  private readonly enabled: boolean;
  private readonly ttlSeconds: number;
  private readonly cookieSecret: string;
  private readonly accounts: Record<
    DemoRole,
    { username: string; passwordHash: string }
  >;
  private readonly loginRateLimiter = new DemoLoginRateLimiter();

  constructor(
    config: DemoAuthConfig,
    private readonly now: () => number = Date.now,
  ) {
    this.enabled =
      config.nodeEnv === "development" &&
      config.enabled === true &&
      isLoopbackHost(config.apiHost ?? "127.0.0.1") &&
      Boolean(
        config.sessionSecret &&
        config.sessionSecret.length >= 32 &&
        config.prescriberUsername &&
        config.pharmacistUsername &&
        config.prescriberPasswordHash &&
        SCRYPT_HASH_PATTERN.test(config.prescriberPasswordHash) &&
        config.pharmacistPasswordHash &&
        SCRYPT_HASH_PATTERN.test(config.pharmacistPasswordHash),
      );
    this.ttlSeconds = config.sessionTtlSeconds ?? DEFAULT_TTL_SECONDS;
    this.cookieSecret = config.sessionSecret ?? "";
    this.accounts = {
      PRESCRIBER: {
        username: config.prescriberUsername ?? "",
        passwordHash: config.prescriberPasswordHash ?? "",
      },
      PHARMACIST: {
        username: config.pharmacistUsername ?? "",
        passwordHash: config.pharmacistPasswordHash ?? "",
      },
    };
  }

  isEnabled() {
    return this.enabled;
  }

  consumeLoginAttempt(account: string, client: string) {
    return this.loginRateLimiter.consume(account, client);
  }

  async login(
    account: unknown,
    password: unknown,
  ): Promise<{
    identity: DemoIdentity;
    cookie: string;
    csrfToken: string;
  } | null> {
    if (
      !this.enabled ||
      (account !== "PRESCRIBER" && account !== "PHARMACIST") ||
      typeof password !== "string"
    )
      return null;
    const role = account as DemoRole;
    const credentials = this.accounts[role];
    if (
      !credentials.username ||
      !(await verifyDemoPassword(password, credentials.passwordHash))
    )
      return null;
    const token = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const signedToken = `${token}.${this.sign(token)}`;
    const expiresAtMs = this.now() + this.ttlSeconds * 1000;
    const identity: DemoIdentity = {
      username: credentials.username,
      role,
      expiresAt: new Date(expiresAtMs).toISOString(),
      demo: true,
    };
    this.sessions.set(createHash("sha256").update(token).digest("hex"), {
      ...identity,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      csrfToken,
    });
    return {
      identity,
      csrfToken,
      cookie: `${COOKIE_NAME}=${encodeURIComponent(signedToken)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${this.ttlSeconds}`,
    };
  }

  identityFromRequest(request: Request): DemoIdentity | null {
    const session = this.sessionFromRequest(request);
    if (!session) return null;
    return {
      username: session.username,
      role: session.role,
      expiresAt: session.expiresAt,
      demo: true,
    };
  }

  csrfMatchesRequest(request: Request, suppliedToken: string | undefined) {
    const session = this.sessionFromRequest(request);
    if (!session || !suppliedToken) return false;
    const expected = Buffer.from(session.csrfToken);
    const supplied = Buffer.from(suppliedToken);
    return (
      supplied.length === expected.length && timingSafeEqual(supplied, expected)
    );
  }

  csrfTokenForRequest(request: Request) {
    return this.sessionFromRequest(request)?.csrfToken ?? null;
  }

  private sessionFromRequest(request: Request): Session | null {
    if (!this.enabled) return null;
    const signedToken = parseCookies(request.headers.cookie).get(COOKIE_NAME);
    const token = signedToken ? this.verifiedToken(signedToken) : null;
    if (!token) return null;
    const hash = createHash("sha256").update(token).digest("hex");
    const session = this.sessions.get(hash);
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= this.now()) {
      this.sessions.delete(hash);
      return null;
    }
    return session;
  }

  destroyRequestSession(request: Request) {
    const signedToken = parseCookies(request.headers.cookie).get(COOKIE_NAME);
    const token = signedToken ? this.verifiedToken(signedToken) : null;
    if (token)
      this.sessions.delete(createHash("sha256").update(token).digest("hex"));
  }

  private sign(token: string) {
    return createHmac("sha256", this.cookieSecret)
      .update(token)
      .digest("base64url");
  }
  private verifiedToken(signedToken: string) {
    const separator = signedToken.lastIndexOf(".");
    if (separator < 1) return null;
    const token = signedToken.slice(0, separator);
    const signature = signedToken.slice(separator + 1);
    const expected = Buffer.from(this.sign(token));
    const supplied = Buffer.from(signature);
    return supplied.length === expected.length &&
      timingSafeEqual(supplied, expected)
      ? token
      : null;
  }

  setCookie(response: Response, cookie: string) {
    response.setHeader("Set-Cookie", cookie);
  }
  clearCookie(response: Response) {
    response.setHeader(
      "Set-Cookie",
      `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
    );
  }
}

export function requireDemoRole(auth: DemoAuthService, role: DemoRole) {
  return (request: Request, response: Response, next: NextFunction) => {
    const identity = auth.identityFromRequest(request);
    if (!identity) {
      response.status(401).json({ error: "AUTHENTICATION_REQUIRED" });
      return;
    }
    if (identity.role !== role) {
      response.status(403).json({ error: "ROLE_FORBIDDEN" });
      return;
    }
    response.locals.demoIdentity = identity;
    next();
  };
}

export function requireDemoSession(auth: DemoAuthService) {
  return (request: Request, response: Response, next: NextFunction) => {
    const identity = auth.identityFromRequest(request);
    if (!identity) {
      response.status(401).json({ error: "AUTHENTICATION_REQUIRED" });
      return;
    }
    response.locals.demoIdentity = identity;
    next();
  };
}

export function requireDemoCsrf(auth: DemoAuthService) {
  return (request: Request, response: Response, next: NextFunction) => {
    if (!auth.identityFromRequest(request)) {
      response.status(401).json({ error: "AUTHENTICATION_REQUIRED" });
      return;
    }
    if (!auth.csrfMatchesRequest(request, request.header("x-medora-csrf"))) {
      response.status(403).json({ error: "CSRF_VALIDATION_FAILED" });
      return;
    }
    response.locals.demoIdentity = auth.identityFromRequest(request);
    next();
  };
}

export const demoSessionCookieName = COOKIE_NAME;
