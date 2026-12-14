// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { App } from "./main.js";
import { SYNTHETIC_EXTRACTION } from "@medora/contracts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:fixture"),
    revokeObjectURL: vi.fn(),
  });
  installApiStub({});
});
function response(
  status: "READY_FOR_REVIEW" | "ABSTAINED" = "READY_FOR_REVIEW",
) {
  const extraction = structuredClone(SYNTHETIC_EXTRACTION);
  extraction.medications.push(structuredClone(extraction.medications[0]!));
  const first = extraction.medications[0]!;
  first.name = {
    value: "SYNTHETIC MED A",
    confidence: 1,
    uncertainty: "CLEAR",
    sources: [
      {
        sourceId: "a",
        origin: "OCR",
        page: 1,
        text: "SYNTHETIC MED A",
        region: { x: 10, y: 20, width: 100, height: 30 },
      },
    ],
  };
  first.strength = {
    value: null,
    confidence: null,
    uncertainty: "AMBIGUOUS",
    sources: [
      {
        sourceId: "b",
        origin: "OCR",
        page: 1,
        text: "50 mg / 500 mg",
        region: { x: 20, y: 50, width: 80, height: 20 },
      },
    ],
    alternatives: ["50 mg", "500 mg"],
  };
  const second = extraction.medications[1]!;
  second.name = {
    value: "SYNTHETIC MED B",
    confidence: 1,
    uncertainty: "CLEAR",
    sources: [
      { sourceId: "c", origin: "OCR", page: 1, text: "SYNTHETIC MED B" },
    ],
  };
  const pipeline = {
    imageQuality: {
      width: 1200,
      height: 900,
      format: "png",
      bytes: 1000,
      blurVariance: 200,
      contrastStandardDeviation: 50,
      warnings: [],
    },
    ocr: { provider: "synthetic", text: "SYNTHETIC", pages: [] },
    validation: {
      overallStatus: status,
      eligibleForProfessionalReview: status !== "ABSTAINED",
      flaggedFields: [
        {
          path: "medications[0].strength",
          value: null,
          alternatives: ["50 mg", "500 mg"],
          reasonCode: "FIELD_AMBIGUOUS",
          explanation: "Clarification required.",
          critical: true,
          sources: first.strength.sources,
        },
      ],
      requiredNextAction:
        status === "ABSTAINED"
          ? "CORRECT_OR_RECAPTURE_SOURCE"
          : "SEND_TO_PROFESSIONAL_REVIEW",
      extraction,
    },
  };
  return {
    prescriptionId: "c6bff491-3d4a-45ad-80bc-c0b71c648b3a",
    versionId: "06ebc61f-5567-4b78-a1c8-a5cd9ab23873",
    versionNumber: 1,
    imageAssetId: "b8e4f1a7-d70d-45bc-a84a-425537913c89",
    state: status === "ABSTAINED" ? "ABSTAINED" : "NEEDS_REVIEW",
    result: pipeline,
  };
}
function installApiStub(
  processBody: unknown,
  processStatus = 200,
  nonJson = false,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/auth/demo/session"))
        return new Response(JSON.stringify({ authenticated: false }), {
          status: 401,
        });
      if (url.endsWith("/auth/demo/login")) {
        const requestBody = JSON.parse(String(init?.body)) as {
          account: "PRESCRIBER" | "PHARMACIST";
        };
        return new Response(
          JSON.stringify({
            authenticated: true,
            identity: {
              username: `demo-${requestBody.account.toLowerCase()}`,
              role: requestBody.account,
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
              demo: true,
            },
            csrfToken: "synthetic-csrf-token-012345678901234567890123456789",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/auth/demo/logout"))
        return new Response(null, { status: 204 });
      if (nonJson) return new Response("bad", { status: processStatus });
      return new Response(JSON.stringify(processBody), {
        status: processStatus,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
}
async function signIn(account: "PRESCRIBER" | "PHARMACIST" = "PRESCRIBER") {
  await screen.findByLabelText("Demo password");
  fireEvent.click(
    screen.getByRole("button", {
      name: account === "PRESCRIBER" ? /prescriber demo/i : /pharmacist demo/i,
    }),
  );
  fireEvent.change(screen.getByLabelText("Demo password"), {
    target: { value: "synthetic test password" },
  });
  fireEvent.click(screen.getByRole("button", { name: /sign in to demo/i }));
  await screen.findByText("SYNTHETIC DATA ONLY");
}
function file() {
  return new File([new Uint8Array([1, 2, 3])], "synthetic.png", {
    type: "image/png",
  });
}

describe("rendered prescription workflow", () => {
  it("shows review controls only to the pharmacist and submits the current version without instruction edits", async () => {
    const fixture = response("READY_FOR_REVIEW");
    installApiStub(fixture);
    const fallback = vi.mocked(fetch).getMockImplementation()!;
    const reviewId = "1db6ab46-371e-48ca-9d42-35f9f3c0a1d7",
      verificationId = "8d9bb63a-8f0f-48c6-bb81-929e01742da3";
    let reviewRecord: unknown = null,
      verificationRecord: unknown = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/pharmacist-reviews") && init?.method === "POST") {
          reviewRecord = {
            id: reviewId,
            prescriptionId: fixture.prescriptionId,
            versionId: fixture.versionId,
            actorId: "demo:demo-pharmacist",
            identityMode: "SIMULATED",
            outcome: "REVIEWED",
            reason: null,
            supportingReferenceId: null,
            referenceStatus: "UNVERIFIED_REFERENCE",
            createdAt: new Date().toISOString(),
          };
          return new Response(JSON.stringify(reviewRecord), { status: 201 });
        }
        if (url.endsWith("/pharmacist-reviews"))
          return new Response(
            JSON.stringify({
              prescriptionId: fixture.prescriptionId,
              reviews: reviewRecord ? [reviewRecord] : [],
            }),
          );
        if (
          url.endsWith("/dispensing-verifications") &&
          init?.method === "POST"
        ) {
          const body = JSON.parse(String(init.body)) as {
            outcome: string;
            product: unknown;
            reason: string;
          };
          verificationRecord = {
            id: verificationId,
            prescriptionId: fixture.prescriptionId,
            versionId: fixture.versionId,
            actorId: "demo:demo-pharmacist",
            identityMode: "SIMULATED",
            outcome: body.outcome,
            product: body.product,
            reason: body.reason ?? null,
            supportingReferenceId: null,
            referenceStatus: "UNVERIFIED_REFERENCE",
            createdAt: new Date().toISOString(),
          };
          return new Response(JSON.stringify(verificationRecord), {
            status: 201,
          });
        }
        if (url.endsWith("/dispensing-verifications"))
          return new Response(
            JSON.stringify({
              prescriptionId: fixture.prescriptionId,
              verifications: verificationRecord ? [verificationRecord] : [],
            }),
          );
        if (
          url.endsWith(
            `/synthetic/prescriptions/${fixture.prescriptionId}/versions`,
          )
        )
          return new Response(
            JSON.stringify({
              prescriptionId: fixture.prescriptionId,
              versions: [
                {
                  id: fixture.versionId,
                  prescriptionId: fixture.prescriptionId,
                  versionNumber: 1,
                  parentVersionId: null,
                  origin: "AI_EXTRACTION",
                  snapshot: fixture.result,
                  providerMetadata: {},
                  engineMetadata: {},
                  creatorId: "MEDORA_SYSTEM",
                  creatorType: "SYSTEM",
                  createdAt: new Date().toISOString(),
                },
              ],
            }),
          );
        return fallback(input, init);
      }),
    );
    const fetchMock = vi.mocked(fetch);
    render(<App />);
    await signIn("PHARMACIST");
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect(
      await screen.findByRole("heading", {
        name: /pharmacist prescription review/i,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: /prescriber clarification/i }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /record review/i }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("/pharmacist-reviews"),
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining(fixture.versionId),
        }),
      ),
    );
    expect(
      await screen.findByRole("heading", { name: /dispensing verification/i }),
    ).toBeTruthy();
    const inputs = screen.getAllByRole("textbox");
    for (const [index, value] of [
      "Synthetic item",
      "Synthetic maker",
      "Synthetic strength",
      "Synthetic form",
      "Synthetic quantity",
    ].entries())
      fireEvent.change(inputs[index]!, { target: { value } });
    fireEvent.change(screen.getByLabelText("Outcome"), {
      target: { value: "MISMATCH" },
    });
    fireEvent.change(screen.getByLabelText(/reason \(required\)/i), {
      target: { value: "Synthetic mismatch reason." },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /record dispensing verification/i }),
    );
    expect(
      (await screen.findAllByText(/MISMATCH · ESCALATED/)).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText(/Synthetic item · Synthetic maker · Synthetic strength/),
    ).toBeTruthy();
  });
  it("shows the simulated role and signs out without persisting browser identity", async () => {
    render(<App />);
    await signIn("PHARMACIST");
    expect(screen.getByText("SIMULATED PHARMACIST")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(await screen.findByText(/simulated identities only/i)).toBeTruthy();
  });
  it("returns to sign-in with an expiry message when the API rejects an expired session", async () => {
    installApiStub({ error: "AUTHENTICATION_REQUIRED" }, 401);
    render(<App />);
    await signIn();
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect(await screen.findByText(/your demo session expired/i)).toBeTruthy();
  });
  it("shows a disabled-state message when demo auth is not enabled server-side", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "DEMO_AUTH_DISABLED" }), {
            status: 404,
          }),
      ),
    );
    render(<App />);
    expect(
      await screen.findByText(/demo authentication is disabled/i),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText("Demo password") as HTMLInputElement).disabled,
    ).toBe(true);
  });
  it("supports file selection, preview, multiple medication review, citations and abstention", async () => {
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:synthetic"),
      revokeObjectURL: vi.fn(),
    });
    installApiStub(response("ABSTAINED"));
    render(<App />);
    await signIn();
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    expect(await screen.findByText("synthetic.png")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect(await screen.findByText("Medication 2")).toBeTruthy();
    expect(screen.getByText("SYNTHETIC MED B")).toBeTruthy();
    expect(screen.getAllByText("ABSTAINED").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /50 mg \/ 500 mg/i }));
    expect(document.querySelector(".source-box")).toBeTruthy();
    expect(screen.getAllByText("ABSTAINED").length).toBeGreaterThan(0);
  });
  it("supports drag-and-drop and displays API upload errors", async () => {
    installApiStub({ error: "IMAGE_NOT_IN_SYNTHETIC_FIXTURE_SET" }, 400);
    render(<App />);
    await signIn();
    const drop = screen.getByRole("button", {
      name: /drop a synthetic image/i,
    });
    fireEvent.drop(drop, { dataTransfer: { files: [file()] } });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /only medora's labelled synthetic sample/i,
    );
  });
  it("keeps clarification prescriber-only and records a provenance-aware revision", async () => {
    const processed = response("ABSTAINED");
    const prescriptionId = processed.prescriptionId;
    const baseVersionId = processed.versionId;
    const versionId = "a6c5dd40-02e8-45ce-85da-b71ed6bddf5e";
    let history: unknown[] = [];
    let versions: unknown[] = [
      {
        id: baseVersionId,
        prescriptionId,
        versionNumber: 1,
        parentVersionId: null,
        origin: "AI_EXTRACTION",
        snapshot: processed.result,
        providerMetadata: {},
        engineMetadata: {},
        creatorId: "MEDORA_SYSTEM",
        creatorType: "SYSTEM",
        createdAt: new Date().toISOString(),
      },
    ];
    const revisedExtraction = structuredClone(processed.result);
    const revisedStrength =
      revisedExtraction.validation.extraction!.medications[0]!.strength;
    revisedStrength.value = "SYNTHETIC CONFIRMED STRENGTH";
    revisedStrength.confidence = null;
    revisedStrength.uncertainty = "CLEAR";
    revisedStrength.sources = [];
    revisedStrength.alternatives = [];
    revisedStrength.provenance = {
      kind: "PRESCRIBER_CONFIRMED",
      clarificationId: "bc251c1b-18e0-4636-87dd-0995536e727e",
      actorId: "demo:demo-prescriber",
      identityMode: "SIMULATED",
      referenceStatus: "UNVERIFIED_REFERENCE",
      timestamp: new Date().toISOString(),
      evidenceType: "PRESCRIBER_CONFIRMATION",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/auth/demo/session"))
          return new Response(JSON.stringify({ authenticated: false }), {
            status: 401,
          });
        if (url.endsWith("/auth/demo/login")) {
          const account = (
            JSON.parse(String(init?.body)) as { account: string }
          ).account;
          return new Response(
            JSON.stringify({
              authenticated: true,
              identity: {
                username: `demo-${account.toLowerCase()}`,
                role: account,
                expiresAt: new Date(Date.now() + 3600000).toISOString(),
                demo: true,
              },
              csrfToken: "synthetic-csrf-token-012345678901234567890123456789",
            }),
          );
        }
        if (url.endsWith("/auth/demo/logout"))
          return new Response(null, { status: 204 });
        if (url.endsWith("/synthetic/prescriptions/process"))
          return new Response(JSON.stringify(processed));
        if (
          url.endsWith(
            `/synthetic/prescriptions/${prescriptionId}/clarifications`,
          ) &&
          init?.method === "POST"
        ) {
          const body = JSON.parse(String(init.body)) as {
            changes: Array<{ field: string; proposedValue: string }>;
          };
          history = [
            {
              id: "bc251c1b-18e0-4636-87dd-0995536e727e",
              prescriptionId,
              baseVersionId,
              resultingVersionId: versionId,
              actorId: "demo:demo-prescriber",
              actorType: "PRESCRIBER",
              identityMode: "SIMULATED",
              operationType: "MISSING_OR_AMBIGUOUS",
              reason: "Synthetic prescriber confirmation reason.",
              changes: body.changes.map((change) => ({
                medicationIndex: 0,
                field: change.field,
                proposedValue: change.proposedValue,
                previousValue: null,
                previousUncertainty: "AMBIGUOUS",
                provenance: "PRESCRIBER_CONFIRMED",
              })),
              evidenceType: "PRESCRIBER_CONFIRMATION",
              supportingReferenceId: null,
              safetyOutcome: "ABSTAINED",
              createdAt: new Date().toISOString(),
            },
          ];
          const version = {
            id: versionId,
            prescriptionId,
            versionNumber: 2,
            parentVersionId: baseVersionId,
            origin: "PROFESSIONAL_REVISION",
            snapshot: revisedExtraction,
            providerMetadata: {},
            engineMetadata: {},
            creatorId: "demo:demo-prescriber",
            creatorType: "PRESCRIBER",
            createdAt: new Date().toISOString(),
          };
          versions = [versions[0], version];
          return new Response(
            JSON.stringify({
              prescriptionId,
              state: "ABSTAINED",
              clarification: history[0],
              version,
            }),
            { status: 201 },
          );
        }
        if (
          url.endsWith(
            `/synthetic/prescriptions/${prescriptionId}/clarifications`,
          )
        )
          return new Response(
            JSON.stringify({ prescriptionId, clarifications: history }),
          );
        if (url.endsWith(`/synthetic/prescriptions/${prescriptionId}/versions`))
          return new Response(JSON.stringify({ prescriptionId, versions }));
        return new Response(JSON.stringify({ prescriptionId, versions: [] }));
      }),
    );
    render(<App />);
    await signIn();
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect(
      await screen.findByRole("heading", { name: /prescriber clarification/i }),
    ).toBeTruthy();
    expect(
      screen.getAllByText("Original extraction: Not extracted").length,
    ).toBeGreaterThan(0);
    fireEvent.change(
      document.querySelectorAll(".clarification-field input")[1]!,
      { target: { value: "SYNTHETIC CONFIRMED STRENGTH" } },
    );
    fireEvent.change(screen.getByLabelText("Reason for clarification"), {
      target: { value: "Synthetic prescriber confirmation reason." },
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: /submit clarification and revalidate/i,
      }),
    );
    expect(
      await screen.findByText("SYNTHETIC CONFIRMED STRENGTH"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        document.querySelector(".clarification-history")?.textContent,
      ).toContain("Evidence type: PRESCRIBER CONFIRMATION"),
    );
    expect(
      document.querySelector(".clarification-history")?.textContent,
    ).toContain(
      "Not extracted → SYNTHETIC CONFIRMED STRENGTH · PRESCRIBER CONFIRMED",
    );
    expect(screen.getAllByText("ABSTAINED").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Approval and schedule generation are unavailable/),
    ).toBeTruthy();
  });
  it("does not expose the clarification form to the pharmacist role", async () => {
    installApiStub(response("ABSTAINED"));
    render(<App />);
    await signIn("PHARMACIST");
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    await screen.findByText("SYNTHETIC MED A");
    expect(
      screen.queryByRole("heading", { name: /prescriber clarification/i }),
    ).toBeNull();
  });
  it("handles non-JSON responses without exposing a parse exception", async () => {
    installApiStub({}, 502, true);
    render(<App />);
    await signIn();
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /invalid response/i,
    );
  });
  it("rejects malformed pipeline payloads instead of rendering them", async () => {
    installApiStub({ validation: { overallStatus: "APPROVED" } });
    render(<App />);
    await signIn();
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /incomplete or invalid review data/i,
    );
  });
  it("cleans the preview URL when the selected image is removed", async () => {
    const revoke = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:x"),
      revokeObjectURL: revoke,
    });
    render(<App />);
    await signIn();
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /remove image/i }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:x"));
  });
  it("revokes the preview URL when the review component unmounts and resets file input", async () => {
    const revoke = vi.fn();
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:unmount"),
      revokeObjectURL: revoke,
    });
    const view = render(<App />);
    await signIn();
    const input = document.querySelector("input[type=file]")!;
    fireEvent.change(input, { target: { files: [file()] } });
    expect((input as HTMLInputElement).value).toBe("");
    view.unmount();
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:unmount"));
  });

  it("reloads a saved synthetic prescription, version history, and authenticated image after refresh", async () => {
    const id = "c6bff491-3d4a-45ad-80bc-c0b71c648b3a";
    const saved = response("ABSTAINED");
    const currentVersion = {
      id: saved.versionId,
      prescriptionId: id,
      versionNumber: 1,
      parentVersionId: null,
      origin: "AI_EXTRACTION",
      snapshot: saved.result,
      providerMetadata: { extractionProvider: "synthetic" },
      engineMetadata: { safetyEngine: "synthetic" },
      creatorId: "MEDORA_SYSTEM",
      creatorType: "SYSTEM",
      createdAt: new Date().toISOString(),
    };
    const detail = {
      prescription: {
        id,
        state: "ABSTAINED",
        currentVersionId: saved.versionId,
        synthetic: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        imageAssets: [
          {
            id: saved.imageAssetId,
            mimeType: "image/png",
            byteLength: 10,
            createdAt: new Date().toISOString(),
          },
        ],
        attempts: [
          {
            id: "250e3d0b-9570-4c6d-9f5f-c33ea4f0527e",
            prescriptionId: id,
            attemptNumber: 1,
            startedAt: new Date().toISOString(),
            completedAt: new Date().toISOString(),
            outcome: "SUCCEEDED",
            errorCode: null,
          },
        ],
      },
      currentVersion,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/auth/demo/session"))
          return new Response(
            JSON.stringify({
              identity: {
                username: "demo-prescriber",
                role: "PRESCRIBER",
                expiresAt: new Date(Date.now() + 3600000).toISOString(),
                demo: true,
              },
              csrfToken: "synthetic-csrf-token-012345678901234567890123456789",
            }),
            { status: 200 },
          );
        if (url.endsWith(`/synthetic/prescriptions/${id}/versions`))
          return new Response(
            JSON.stringify({ prescriptionId: id, versions: [currentVersion] }),
          );
        if (url.endsWith(`/synthetic/prescriptions/${id}`))
          return new Response(JSON.stringify(detail));
        if (url.includes("/images/"))
          return new Response(new Uint8Array([1, 2, 3]), {
            headers: { "Content-Type": "image/png" },
          });
        return new Response(JSON.stringify({ error: "not found" }), {
          status: 404,
        });
      }),
    );
    window.history.pushState({}, "", `/?prescriptionId=${id}`);
    render(<App />);
    expect(await screen.findByText(`Prescription ${id}`)).toBeTruthy();
    expect(await screen.findByText("SYNTHETIC MED A")).toBeTruthy();
    expect(screen.getByText("Version history")).toBeTruthy();
    expect(
      document
        .querySelector('img[alt="Original synthetic prescription image"]')
        ?.getAttribute("src"),
    ).toContain(`/images/${saved.imageAssetId}`);
  });
});
