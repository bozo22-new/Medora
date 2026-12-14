import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  DemoIdentity,
  PipelineResponse,
  ClarificationRecord,
  PharmacistReviewRecord,
  DispensingVerificationRecord,
  PrescriptionDetail,
  PrescriptionVersion,
  PrescriptionExtraction,
  SourceReference,
  ProcessingAttempt,
} from "@medora/contracts";
import {
  DemoIdentitySchema,
  ClarificationHistorySchema,
  ClarificationSubmissionResultSchema,
  PharmacistReviewHistorySchema,
  DispensingVerificationHistorySchema,
  PersistedProcessingResultSchema,
  PrescriptionDetailSchema,
  PrescriptionVersionHistorySchema,
} from "@medora/contracts";
import {
  imageAspectRatio,
  sourceBoxPercent,
  uploadErrorMessage,
  validateUpload,
  type UiProcessingState,
} from "./workflow.js";
import "./style.css";

type UiState = UiProcessingState;
type PipelineResult = PipelineResponse;
const fields = [
  ["name", "Medicine name"],
  ["strength", "Strength"],
  ["dose", "Dose"],
  ["frequency", "Frequency"],
  ["duration", "Duration"],
  ["route", "Route"],
  ["foodInstructions", "Food instructions"],
] as const;
const prettyState: Record<UiState, string> = {
  UPLOADED: "Image ready",
  EXTRACTING: "Reading image",
  NEEDS_REVIEW: "Needs professional review",
  ABSTAINED: "Unable to safely extract",
  PROCESSING_FAILED: "Processing failed · retry available",
};

export function App() {
  const [identity, setIdentity] = useState<DemoIdentity | null>(null);
  const [csrfToken, setCsrfToken] = useState("");
  const [authReady, setAuthReady] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(true);
  const [selectedAccount, setSelectedAccount] = useState<
    "PRESCRIBER" | "PHARMACIST"
  >("PRESCRIBER");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [result, setResult] = useState<PipelineResult | null>(null);
  const [prescriptionId, setPrescriptionId] = useState("");
  const [currentVersionId, setCurrentVersionId] = useState("");
  const [versionNumber, setVersionNumber] = useState<number | null>(null);
  const [versions, setVersions] = useState<PrescriptionVersion[]>([]);
  const [attempts, setAttempts] = useState<ProcessingAttempt[]>([]);
  const [clarifications, setClarifications] = useState<ClarificationRecord[]>(
    [],
  );
  const [pharmacistReviews, setPharmacistReviews] = useState<
    PharmacistReviewRecord[]
  >([]);
  const [reviewOutcome, setReviewOutcome] = useState<
    "REVIEWED" | "CLARIFICATION_REQUIRED" | "UNABLE_TO_VERIFY"
  >("REVIEWED");
  const [reviewReason, setReviewReason] = useState("");
  const [dispensingVerifications, setDispensingVerifications] = useState<
    DispensingVerificationRecord[]
  >([]);
  const [dispenseOutcome, setDispenseOutcome] = useState<
    "MATCH" | "MISMATCH" | "UNABLE_TO_VERIFY"
  >("MATCH");
  const [dispenseReason, setDispenseReason] = useState("");
  const [dispensedProduct, setDispensedProduct] = useState({
    medicineName: "",
    manufacturer: "",
    strength: "",
    dosageForm: "",
    quantity: "",
  });
  const [clarificationValues, setClarificationValues] = useState<
    Record<string, string>
  >({});
  const [clarificationOperation, setClarificationOperation] = useState<
    "EXTRACTION_CORRECTION" | "MISSING_OR_AMBIGUOUS"
  >("MISSING_OR_AMBIGUOUS");
  const [clarificationReason, setClarificationReason] = useState("");
  const [clarificationEvidence, setClarificationEvidence] = useState(
    "PRESCRIBER_CONFIRMATION",
  );
  const [clarificationReference, setClarificationReference] = useState("");
  const [clarificationBusy, setClarificationBusy] = useState(false);
  const [recordBusy, setRecordBusy] = useState(false);
  const [state, setState] = useState<UiState>("UPLOADED");
  const [error, setError] = useState("");
  const [activeSource, setActiveSource] = useState<SourceReference | null>(
    null,
  );
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let active = true;
    void fetch("/api/auth/demo/session")
      .then(async (response) => {
        if (!active) return;
        if (response.status === 404) {
          setAuthEnabled(false);
          setAuthError(
            "Demo authentication is disabled. Enable it in the local API environment to use this workspace.",
          );
          return;
        }
        if (!response.ok) return;
        const payload: unknown = await response.json();
        if (
          typeof payload === "object" &&
          payload !== null &&
          "identity" in payload
        ) {
          const parsed = DemoIdentitySchema.safeParse(payload.identity);
          if (
            parsed.success &&
            "csrfToken" in payload &&
            typeof payload.csrfToken === "string" &&
            payload.csrfToken.length >= 32
          ) {
            setIdentity(parsed.data);
            setCsrfToken(payload.csrfToken);
            const id = new URLSearchParams(window.location.search).get(
              "prescriptionId",
            );
            if (id) void loadPrescription(id);
          }
        }
      })
      .catch(() => {
        if (active) setAuthError("Could not reach the local MEDORA API.");
      })
      .finally(() => {
        if (active) setAuthReady(true);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(
    () => () => {
      if (preview.startsWith("blob:")) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  function choose(candidate?: File) {
    setError("");
    setResult(null);
    setPrescriptionId("");
    setVersionNumber(null);
    setVersions([]);
    setClarifications([]);
    setClarificationValues({});
    setCurrentVersionId("");
    window.history.replaceState({}, "", window.location.pathname);
    setActiveSource(null);
    if (!candidate) return;
    const validationMessage = validateUpload(candidate);
    if (validationMessage) {
      setFile(null);
      setPreview("");
      setError(validationMessage);
      return;
    }
    setFile(candidate);
    setState("UPLOADED");
    setPreview(URL.createObjectURL(candidate));
  }

  async function processImage() {
    if (!file) return;
    setState("EXTRACTING");
    setError("");
    const data = new FormData();
    data.append("image", file);
    try {
      const response = await fetch("/api/synthetic/prescriptions/process", {
        method: "POST",
        headers: {
          "X-Medora-Synthetic-Data": "true",
          "X-Medora-CSRF": csrfToken,
        },
        body: data,
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new Error(
          "The MEDORA API returned an invalid response. Try again.",
        );
      }
      if (!response.ok) {
        if (response.status === 401) {
          setAuthError("Your demo session expired. Sign in again.");
          setIdentity(null);
          setCsrfToken("");
          throw new Error("Your demo session expired. Sign in again.");
        }
        const code =
          typeof body === "object" &&
          body !== null &&
          "error" in body &&
          typeof body.error === "string"
            ? body.error
            : undefined;
        if (
          typeof body === "object" &&
          body !== null &&
          "prescriptionId" in body &&
          typeof body.prescriptionId === "string" &&
          "state" in body &&
          body.state === "PROCESSING_FAILED"
        ) {
          await loadPrescription(body.prescriptionId);
          setState("PROCESSING_FAILED");
          setError(uploadErrorMessage(code));
          return;
        }
        throw new Error(uploadErrorMessage(code));
      }
      const parsed = PersistedProcessingResultSchema.safeParse(body);
      if (!parsed.success)
        throw new Error(
          "The MEDORA API returned incomplete or invalid review data.",
        );
      const output = parsed.data;
      setPrescriptionId(output.prescriptionId);
      setCurrentVersionId(output.versionId);
      setVersionNumber(output.versionNumber);
      setResult(output.result);
      setState(output.state === "ABSTAINED" ? "ABSTAINED" : "NEEDS_REVIEW");
      setPreview(
        `/api/synthetic/prescriptions/${output.prescriptionId}/images/${output.imageAssetId}`,
      );
      window.history.replaceState(
        {},
        "",
        `?prescriptionId=${output.prescriptionId}`,
      );
      void loadVersions(output.prescriptionId);
      void loadClarifications(output.prescriptionId);
      void loadPharmacistReviews(output.prescriptionId);
      void loadDispensingVerifications(output.prescriptionId);
      void loadPrescription(output.prescriptionId);
    } catch (caught) {
      setState("UPLOADED");
      setError(
        caught instanceof TypeError
          ? "Could not reach the MEDORA API. Start the backend and try again."
          : caught instanceof Error
            ? caught.message
            : "Upload failed. Try again.",
      );
    }
  }

  async function loadPrescription(id: string) {
    setRecordBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/synthetic/prescriptions/${id}`);
      if (!response.ok)
        throw new Error("Saved synthetic prescription could not be loaded.");
      const parsed = PrescriptionDetailSchema.safeParse(await response.json());
      if (!parsed.success)
        throw new Error("The API returned invalid saved prescription data.");
      applyDetail(parsed.data);
      void loadVersions(id);
      void loadClarifications(id);
      void loadPharmacistReviews(id);
      void loadDispensingVerifications(id);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Saved prescription could not be loaded.",
      );
    } finally {
      setRecordBusy(false);
    }
  }

  function applyDetail(detail: PrescriptionDetail) {
    const prescription = detail.prescription;
    setPrescriptionId(prescription.id);
    setCurrentVersionId(detail.currentVersion?.id ?? "");
    setState(prescription.state as UiState);
    setAttempts(prescription.attempts);
    setVersionNumber(detail.currentVersion?.versionNumber ?? 0);
    setResult(detail.currentVersion?.snapshot ?? null);
    setFile(null);
    const image = prescription.imageAssets[0];
    setPreview(
      image
        ? `/api/synthetic/prescriptions/${prescription.id}/images/${image.id}`
        : "",
    );
  }

  async function loadVersions(id: string) {
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${id}/versions`,
      );
      if (!response.ok) return;
      const parsed = PrescriptionVersionHistorySchema.safeParse(
        await response.json(),
      );
      if (parsed.success) setVersions(parsed.data.versions);
    } catch {
      /* Version history is optional if the API is temporarily unavailable. */
    }
  }

  async function loadClarifications(id: string) {
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${id}/clarifications`,
      );
      if (!response.ok) return;
      const parsed = ClarificationHistorySchema.safeParse(
        await response.json(),
      );
      if (parsed.success) setClarifications(parsed.data.clarifications);
    } catch {
      /* Clarification history remains available from persisted versions. */
    }
  }

  async function loadPharmacistReviews(id: string) {
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${id}/pharmacist-reviews`,
      );
      if (!response.ok) return;
      const parsed = PharmacistReviewHistorySchema.safeParse(
        await response.json(),
      );
      if (parsed.success) setPharmacistReviews(parsed.data.reviews);
    } catch {
      /* history can be reloaded later */
    }
  }
  async function loadDispensingVerifications(id: string) {
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${id}/dispensing-verifications`,
      );
      if (!response.ok) return;
      const parsed = DispensingVerificationHistorySchema.safeParse(
        await response.json(),
      );
      if (parsed.success) setDispensingVerifications(parsed.data.verifications);
    } catch {
      /* persisted history can be fetched later */
    }
  }
  async function submitDispensingVerification(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    if (!prescriptionId || !currentVersionId || identity?.role !== "PHARMACIST")
      return;
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${prescriptionId}/dispensing-verifications`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Medora-CSRF": csrfToken,
            "X-Medora-Synthetic-Data": "true",
          },
          body: JSON.stringify({
            expectedVersionId: currentVersionId,
            outcome: dispenseOutcome,
            product: dispensedProduct,
            ...(dispenseReason.trim() ? { reason: dispenseReason.trim() } : {}),
          }),
        },
      );
      const payload = await response.json();
      if (!response.ok)
        throw new Error(
          `Dispensing verification failed (${payload.error ?? response.status}).`,
        );
      setDispenseReason("");
      await loadDispensingVerifications(prescriptionId);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Dispensing verification failed.",
      );
    }
  }
  async function submitPharmacistReview(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    if (!prescriptionId || !currentVersionId || identity?.role !== "PHARMACIST")
      return;
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${prescriptionId}/pharmacist-reviews`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Medora-CSRF": csrfToken,
            "X-Medora-Synthetic-Data": "true",
          },
          body: JSON.stringify({
            expectedVersionId: currentVersionId,
            outcome: reviewOutcome,
            ...(reviewReason.trim() ? { reason: reviewReason.trim() } : {}),
          }),
        },
      );
      const payload = await response.json();
      if (!response.ok)
        throw new Error(`Review failed (${payload.error ?? response.status}).`);
      setReviewReason("");
      await loadPharmacistReviews(prescriptionId);
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Review could not be saved.",
      );
    }
  }

  async function submitClarification(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !prescriptionId ||
      !currentVersionId ||
      !result ||
      identity?.role !== "PRESCRIBER"
    )
      return;
    const changes = Object.entries(clarificationValues)
      .map(([key, proposedValue]) => {
        const [index, field] = key.split(":");
        return {
          medicationIndex: Number(index),
          field,
          proposedValue: proposedValue.trim(),
        };
      })
      .filter((change) => change.proposedValue.length > 0);
    if (!changes.length) {
      setError("Enter at least one proposed clarification value.");
      return;
    }
    setClarificationBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${prescriptionId}/clarifications`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Medora-CSRF": csrfToken,
            "X-Medora-Synthetic-Data": "true",
          },
          body: JSON.stringify({
            expectedVersionId: currentVersionId,
            operationType: clarificationOperation,
            reason: clarificationReason,
            evidenceType: clarificationEvidence,
            ...(clarificationReference.trim()
              ? { supportingReferenceId: clarificationReference.trim() }
              : {}),
            changes,
          }),
        },
      );
      const body: unknown = await response.json();
      if (!response.ok) {
        const code =
          typeof body === "object" && body !== null && "error" in body
            ? String(body.error)
            : "";
        if (response.status === 409)
          throw new Error(
            "This prescription changed. Reload the latest version before submitting.",
          );
        if (response.status === 422)
          throw new Error(
            `Clarification was not applied (${code}). Review the field and operation, then try again.`,
          );
        throw new Error(uploadErrorMessage(code));
      }
      const parsed = ClarificationSubmissionResultSchema.safeParse(body);
      if (!parsed.success)
        throw new Error("The API returned invalid clarification data.");
      setCurrentVersionId(parsed.data.version.id);
      setVersionNumber(parsed.data.version.versionNumber);
      setResult(parsed.data.version.snapshot);
      setState(parsed.data.state as UiState);
      setClarifications((current) => [...current, parsed.data.clarification]);
      setClarificationValues({});
      setClarificationReason("");
      setClarificationReference("");
      await Promise.all([
        loadVersions(prescriptionId),
        loadClarifications(prescriptionId),
      ]);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Clarification could not be submitted.",
      );
    } finally {
      setClarificationBusy(false);
    }
  }

  async function retryProcessing() {
    if (
      !prescriptionId ||
      versionNumber === null ||
      state !== "PROCESSING_FAILED"
    )
      return;
    setRecordBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/synthetic/prescriptions/${prescriptionId}/retry`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Medora-CSRF": csrfToken,
          },
          body: JSON.stringify({ expectedVersionNumber: versionNumber }),
        },
      );
      const body: unknown = await response.json();
      if (!response.ok)
        throw new Error(
          uploadErrorMessage(
            typeof body === "object" && body !== null && "error" in body
              ? String(body.error)
              : undefined,
          ),
        );
      const parsed = PersistedProcessingResultSchema.safeParse(body);
      if (!parsed.success)
        throw new Error("The API returned invalid retry data.");
      setResult(parsed.data.result);
      setState(
        parsed.data.state === "ABSTAINED" ? "ABSTAINED" : "NEEDS_REVIEW",
      );
      setVersionNumber(parsed.data.versionNumber);
      setPreview(
        `/api/synthetic/prescriptions/${prescriptionId}/images/${parsed.data.imageAssetId}`,
      );
      void loadVersions(prescriptionId);
    } catch (caught) {
      await loadPrescription(prescriptionId);
      setError(caught instanceof Error ? caught.message : "Retry failed.");
    } finally {
      setRecordBusy(false);
    }
  }

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError("");
    try {
      const response = await fetch("/api/auth/demo/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account: selectedAccount, password }),
      });
      const payload: unknown = await response.json();
      if (!response.ok)
        throw new Error(
          response.status === 404
            ? "Demo authentication is disabled in the API."
            : response.status === 401
              ? "The demo password was not accepted."
              : response.status === 429
                ? "Too many sign-in attempts. Wait before trying again."
                : "Sign-in could not be completed.",
        );
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("identity" in payload)
      )
        throw new Error("The API returned invalid session data.");
      const parsed = DemoIdentitySchema.safeParse(payload.identity);
      if (
        !parsed.success ||
        !("csrfToken" in payload) ||
        typeof payload.csrfToken !== "string" ||
        payload.csrfToken.length < 32
      )
        throw new Error("The API returned invalid session data.");
      setIdentity(parsed.data);
      setCsrfToken(payload.csrfToken);
      setPassword("");
      setAuthEnabled(true);
      const id = new URLSearchParams(window.location.search).get(
        "prescriptionId",
      );
      if (id) void loadPrescription(id);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Sign-in failed.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function signOut() {
    try {
      await fetch("/api/auth/demo/logout", {
        method: "POST",
        headers: { "X-Medora-CSRF": csrfToken },
      });
    } finally {
      setIdentity(null);
      setCsrfToken("");
      setPassword("");
      setResult(null);
      setPrescriptionId("");
      setCurrentVersionId("");
      setVersionNumber(null);
      setVersions([]);
      setClarifications([]);
      setClarificationValues({});
      setFile(null);
      setPreview("");
    }
  }

  const extraction: PrescriptionExtraction | null =
    result?.validation.extraction ?? null;
  const medications = extraction?.medications ?? [];
  const activeReview = pharmacistReviews.find(
    (r) => r.versionId === currentVersionId,
  );
  const activeDispensing = dispensingVerifications.find(
    (v) => v.versionId === currentVersionId,
  );
  const workflowNextAction =
    state === "PROCESSING_FAILED"
      ? "Retry processing; no extraction version was created."
      : state === "ABSTAINED"
        ? "Blocked: resolve extraction uncertainty before pharmacist verification."
        : activeReview?.outcome === "CLARIFICATION_REQUIRED"
          ? "Clarification requested: prescriber follow-up is required."
          : activeReview?.outcome === "UNABLE_TO_VERIFY"
            ? "Pharmacist review recorded as unable to verify; manual follow-up is required."
            : activeDispensing?.outcome === "MISMATCH"
              ? "Dispensing mismatch escalated; follow-up is required. Prescription instructions were not changed."
              : activeDispensing?.outcome === "UNABLE_TO_VERIFY"
                ? "Dispensing verification could not be completed; manual follow-up is required."
                : activeDispensing?.outcome === "MATCH"
                  ? "Dispensing verification recorded for this version."
                  : activeReview?.outcome === "REVIEWED"
                    ? "Prescription review complete; dispensing verification is available for this version."
                    : state === "NEEDS_REVIEW"
                      ? "Await pharmacist review for this prescription version."
                      : "Waiting for processing to finish.";
  const timeline = [
    ...attempts.map((a) => ({
      at: a.completedAt ?? a.startedAt,
      version: null as number | null,
      title: `Processing attempt ${a.attemptNumber} · ${a.outcome}`,
      detail: a.errorCode ?? "Synthetic processing attempt",
      key: `attempt-${a.id}`,
    })),
    ...versions.map((v) => ({
      at: v.createdAt,
      version: v.versionNumber,
      title: `${v.origin.replaceAll("_", " ")} created`,
      detail: `${v.creatorType} · ${v.id}`,
      key: `version-${v.id}`,
    })),
    ...clarifications.map((c) => ({
      at: c.createdAt,
      version:
        versions.find((v) => v.id === c.resultingVersionId)?.versionNumber ??
        null,
      title: `Prescriber clarification · ${c.safetyOutcome}`,
      detail: c.reason,
      key: `clarification-${c.id}`,
    })),
    ...pharmacistReviews.map((r) => ({
      at: r.createdAt,
      version:
        versions.find((v) => v.id === r.versionId)?.versionNumber ?? null,
      title: `Pharmacist review · ${r.outcome}`,
      detail: `${r.actorId} · simulated${r.reason ? ` · ${r.reason}` : ""}`,
      key: `review-${r.id}`,
    })),
    ...dispensingVerifications.map((v) => ({
      at: v.createdAt,
      version:
        versions.find((x) => x.id === v.versionId)?.versionNumber ?? null,
      title: `Dispensing verification · ${v.outcome}${v.outcome === "MISMATCH" ? " · ESCALATED" : ""}`,
      detail: `${v.actorId} · ${v.product.medicineName} · ${v.product.manufacturer}${v.reason ? ` · ${v.reason}` : ""}`,
      key: `dispensing-${v.id}`,
    })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const activeStyle =
    activeSource && result
      ? sourceBoxPercent(activeSource, result.imageQuality)
      : null;
  if (!authReady)
    return <main className="auth-loading">Loading local demo session…</main>;
  if (!identity)
    return (
      <main className="auth-page">
        <section className="auth-card">
          <div className="brand-mark auth-mark">M</div>
          <p className="eyebrow">MEDORA · DEVELOPMENT WORKSPACE</p>
          <h1>
            Sign in to the
            <br />
            <em>review workspace.</em>
          </h1>
          <div className="demo-warning">
            <b>Simulated identities only</b>
            <br />
            These demo accounts do not represent verified pharmacists or
            prescribers. Synthetic fixtures only.
          </div>
          {!authEnabled && (
            <div role="alert" className="error-box">
              {authError || "Demo authentication is disabled."}
            </div>
          )}
          <form onSubmit={signIn}>
            <label className="auth-label">Choose a simulated role</label>
            <div className="role-choice">
              <button
                type="button"
                className={
                  selectedAccount === "PRESCRIBER" ? "role-selected" : ""
                }
                onClick={() => setSelectedAccount("PRESCRIBER")}
              >
                Prescriber demo
              </button>
              <button
                type="button"
                className={
                  selectedAccount === "PHARMACIST" ? "role-selected" : ""
                }
                onClick={() => setSelectedAccount("PHARMACIST")}
              >
                Pharmacist demo
              </button>
            </div>
            <label className="auth-label" htmlFor="demo-password">
              Demo password
            </label>
            <input
              id="demo-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              disabled={!authEnabled}
            />
            {authError && authEnabled && (
              <div role="alert" className="error-box">
                {authError}
              </div>
            )}
            <button
              className="primary-button auth-submit"
              disabled={!authEnabled || authBusy || !password}
            >
              {authBusy ? "Signing in…" : "Sign in to demo"}
            </button>
          </form>
          <p className="auth-foot">
            Local development only · No real patient data · No approval or
            schedule actions
          </p>
        </section>
      </main>
    );
  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="MEDORA home">
          <span className="brand-mark">M</span>
          <span>
            MEDORA<small>PROFESSIONAL WORKSPACE</small>
          </span>
        </a>
        <div className="header-right">
          <span className="synthetic-pill">
            <i />
            SYNTHETIC DATA ONLY
          </span>
          <div className="signed-in">
            <span className="avatar">
              {identity.role === "PRESCRIBER" ? "PD" : "PH"}
            </span>
            <span>
              <b>{identity.username}</b>
              <small>SIMULATED {identity.role}</small>
            </span>
            <button className="text-button" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </div>
      </header>
      <main id="top" className="workspace">
        <div className="intro">
          <div>
            <p className="eyebrow">
              PRESCRIPTION INTAKE <span> / </span> REVIEW
            </p>
            <h1>
              Understand every detail.
              <br />
              <em>Verify with confidence.</em>
            </h1>
            <p className="intro-copy">
              Review extracted information against the original source before
              any next steps.
            </p>
          </div>
          <div className={`state-chip state-${state.toLowerCase()}`}>
            <span className="state-dot" />
            {prettyState[state]}
          </div>
        </div>
        <div className="notice">
          <span className="notice-icon">i</span>
          <span>
            <strong>Synthetic demonstration</strong> — only provided test images
            can be processed. No real patient prescriptions, schedules or
            approvals.
          </span>
        </div>
        {recordBusy && (
          <div className="notice">Loading saved synthetic record…</div>
        )}
        {prescriptionId && (
          <div className="notice">
            <span>
              <strong>Prescription {prescriptionId}</strong> · Version{" "}
              {versionNumber ?? 0} · Saved synthetic record
            </span>
          </div>
        )}
        {prescriptionId && (
          <section
            className={`workflow-next workflow-${state.toLowerCase()}`}
            aria-live="polite"
          >
            <span className="eyebrow">
              WORKFLOW · VERSION {versionNumber ?? 0}
            </span>
            <strong>
              {state.replaceAll("_", " ")}
              {activeReview
                ? ` · ${activeReview.outcome.replaceAll("_", " ")}`
                : ""}
              {activeDispensing
                ? ` · ${activeDispensing.outcome.replaceAll("_", " ")}`
                : ""}
            </strong>
            <p>{workflowNextAction}</p>
            {identity.role === "PHARMACIST" && state === "ABSTAINED" && (
              <small>
                Pharmacist actions are unavailable while extraction is
                ABSTAINED.
              </small>
            )}
          </section>
        )}
        <section className="upload-card">
          <div className="section-heading">
            <div>
              <span className="step">01</span>
              <div>
                <h2>Prescription image</h2>
                <p>
                  Upload a labelled MEDORA synthetic fixture to start a review.
                </p>
              </div>
            </div>
            {file && (
              <button
                className="text-button"
                onClick={() => {
                  setFile(null);
                  setPreview("");
                  setResult(null);
                  setPrescriptionId("");
                  setCurrentVersionId("");
                  setVersionNumber(null);
                  setVersions([]);
                  setClarifications([]);
                  setClarificationValues({});
                  window.history.replaceState({}, "", window.location.pathname);
                  setError("");
                }}
              >
                Remove image
              </button>
            )}
          </div>
          {!file ? (
            <button
              className={`drop-zone ${dragging ? "dragging" : ""}`}
              onClick={() => fileInput.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                choose(e.dataTransfer.files[0]);
              }}
            >
              <span className="upload-icon">↑</span>
              <strong>Drop a synthetic image here</strong>
              <span>
                or <u>browse files</u>
              </span>
              <small>PNG or JPEG · Up to 8 MB</small>
            </button>
          ) : (
            <div className="selected-file">
              <span className="file-icon">▧</span>
              <div>
                <strong>{file.name}</strong>
                <span>
                  {(file.size / 1024).toFixed(0)} KB · Synthetic fixture
                  verification occurs on the server
                </span>
              </div>
              <span className="ready-tag">READY</span>
            </div>
          )}
          <input
            ref={fileInput}
            className="visually-hidden"
            type="file"
            accept="image/png,image/jpeg"
            onChange={(e) => {
              choose(e.target.files?.[0]);
              e.currentTarget.value = "";
            }}
          />
          {error && (
            <div role="alert" className="error-box">
              <b>Upload could not continue</b>
              <span>{error}</span>
            </div>
          )}
          <div className="upload-actions">
            <span>Protected by server-side synthetic fixture allowlist</span>
            <button
              className="primary-button"
              disabled={!file || state === "EXTRACTING"}
              onClick={processImage}
            >
              {state === "EXTRACTING" ? (
                <>
                  <span className="spinner" />
                  Extracting…
                </>
              ) : (
                "Start extraction"
              )}
              <span aria-hidden="true">↗</span>
            </button>
          </div>
        </section>
        {state === "PROCESSING_FAILED" && prescriptionId && (
          <section className="panel flags" role="alert">
            <h2>Processing failed</h2>
            <p>
              The image and failed attempt are saved. No extraction version was
              created.
            </p>
            <button
              className="primary-button"
              disabled={recordBusy}
              onClick={() => void retryProcessing()}
            >
              {recordBusy ? "Retrying…" : "Retry processing"}
            </button>
          </section>
        )}
        {result && (
          <section className="review-grid" aria-label="Prescription review">
            <article className="panel image-panel">
              <div className="panel-head">
                <div>
                  <span className="step">02</span>
                  <div>
                    <h2>Original source</h2>
                    <p>Tap a source reference to locate it on the image.</p>
                  </div>
                </div>
                <span className="page-label">PAGE 1</span>
              </div>
              <div
                className="image-stage"
                style={
                  result && imageAspectRatio(result.imageQuality)
                    ? { aspectRatio: imageAspectRatio(result.imageQuality)! }
                    : undefined
                }
              >
                <img
                  src={preview}
                  alt="Original synthetic prescription image"
                />
                {activeStyle && (
                  <div className="source-box" style={activeStyle} />
                )}
                {identity.role === "PHARMACIST" &&
                  prescriptionId &&
                  currentVersionId &&
                  state === "NEEDS_REVIEW" &&
                  pharmacistReviews.some(
                    (r) =>
                      r.versionId === currentVersionId &&
                      r.outcome === "REVIEWED",
                  ) &&
                  !dispensingVerifications.some(
                    (v) => v.versionId === currentVersionId,
                  ) && (
                    <form
                      className="clarification-panel"
                      onSubmit={(e) => void submitDispensingVerification(e)}
                    >
                      <h3>Dispensing verification</h3>
                      <p>
                        Record the product actually dispensed for version{" "}
                        {versionNumber}. Outcomes are pharmacist-entered
                        attestations; MEDORA does not compare products or infer
                        equivalence.
                      </p>
                      {(
                        [
                          ["medicineName", "Dispensed medicine name"],
                          ["manufacturer", "Manufacturer"],
                          ["strength", "Dispensed strength"],
                          ["dosageForm", "Dosage form"],
                          ["quantity", "Quantity"],
                        ] as const
                      ).map(([key, label]) => (
                        <label className="auth-label" key={key}>
                          {label}
                          <input
                            required
                            maxLength={200}
                            value={dispensedProduct[key]}
                            onChange={(e) =>
                              setDispensedProduct((v) => ({
                                ...v,
                                [key]: e.target.value,
                              }))
                            }
                          />
                        </label>
                      ))}
                      <label className="auth-label">
                        Outcome
                        <select
                          value={dispenseOutcome}
                          onChange={(e) =>
                            setDispenseOutcome(
                              e.target.value as typeof dispenseOutcome,
                            )
                          }
                        >
                          <option value="MATCH">Match</option>
                          <option value="MISMATCH">Mismatch</option>
                          <option value="UNABLE_TO_VERIFY">
                            Unable to verify
                          </option>
                        </select>
                      </label>
                      {dispenseOutcome !== "MATCH" && (
                        <label className="auth-label">
                          Reason (required)
                          <textarea
                            required
                            minLength={3}
                            maxLength={1000}
                            value={dispenseReason}
                            onChange={(e) => setDispenseReason(e.target.value)}
                          />
                        </label>
                      )}
                      <button className="primary-button">
                        Record dispensing verification
                      </button>
                    </form>
                  )}
              </div>
              <div className="source-legend">
                <span />
                Selected source region
              </div>
            </article>
            <article className="panel extraction-panel">
              <div className="panel-head">
                <div>
                  <span className="step">03</span>
                  <div>
                    <h2>Extracted details</h2>
                    <p>Every field remains traceable to its source.</p>
                  </div>
                </div>
                <span
                  className={`result-tag ${state === "ABSTAINED" ? "blocked" : "review"}`}
                >
                  {state === "ABSTAINED" ? "ABSTAINED" : "REVIEW REQUIRED"}
                </span>
              </div>
              {medications.length === 0 ? (
                <div className="empty-state">
                  No medication details were returned.
                </div>
              ) : (
                <div className="medication-list">
                  {medications.map((medication, medicationIndex) => (
                    <div
                      className="field-list"
                      key={`medication-${medicationIndex}`}
                    >
                      <h3 className="medication-heading">
                        Medication {medicationIndex + 1}
                      </h3>
                      {fields.map(([key, label]) => {
                        const field = medication[key];
                        const flags = result.validation.flaggedFields.filter(
                          (flag) =>
                            flag.path ===
                            `medications[${medicationIndex}].${key}`,
                        );
                        const status = flags.some((flag) =>
                          [
                            "SOURCE_REFERENCE_MISSING",
                            "FIELD_STATUS_CONFLICT",
                            "CONFLICTING_VALUES",
                          ].includes(flag.reasonCode),
                        )
                          ? "CONFLICTING"
                          : field.uncertainty !== "CLEAR"
                            ? field.uncertainty
                            : "CLEAR";
                        return (
                          <div
                            className={`field-row field-${status.toLowerCase()}`}
                            key={key}
                          >
                            <div className="field-top">
                              <span className="field-label">{label}</span>
                              <span
                                className={`field-badge badge-${status.toLowerCase()}`}
                              >
                                {status === "CLEAR"
                                  ? field.provenance?.kind ===
                                    "PRESCRIBER_CONFIRMED"
                                    ? "PRESCRIBER CONFIRMED · SIMULATED"
                                    : field.provenance?.kind ===
                                        "PRESCRIBER_CORRECTED"
                                      ? "PRESCRIBER CORRECTED · SIMULATED"
                                      : field.sources.length > 0
                                        ? "SOURCE MATCHED"
                                        : "TRACEABILITY MISSING"
                                  : status.replace("_", " ")}
                              </span>
                            </div>
                            <div className="field-value">
                              {field.value ?? (
                                <span className="muted-value">
                                  {field.uncertainty === "MISSING"
                                    ? "Not present in source"
                                    : field.uncertainty === "UNREADABLE"
                                      ? "Could not read from source"
                                      : "Needs clarification"}
                                </span>
                              )}
                            </div>
                            <div className="provenance-label">
                              {field.provenance?.kind === "GEMINI_EXTRACTED"
                                ? "AI extracted · Gemini"
                                : field.provenance?.kind === "OCR_DERIVED"
                                  ? "OCR-derived value"
                                  : field.provenance?.kind ===
                                      "SYNTHETIC_FIXTURE"
                                    ? "Synthetic fixture value"
                                    : field.provenance?.kind ===
                                        "PRESCRIBER_CONFIRMED"
                                      ? "Prescriber-confirmed · simulated account"
                                      : field.provenance?.kind ===
                                          "PRESCRIBER_CORRECTED"
                                        ? "Prescriber-corrected · simulated account"
                                        : "AI extraction · provenance not recorded in this legacy snapshot"}
                            </div>
                            {field.alternatives?.length ? (
                              <div className="alternatives">
                                Possible readings:{" "}
                                {field.alternatives.join(" · ")}
                              </div>
                            ) : null}
                            <div className="refs">
                              {field.sources.map((source, i) => (
                                <button
                                  key={`${source.sourceId ?? i}`}
                                  className={`ref-chip ${activeSource === source ? "ref-active" : ""}`}
                                  onClick={() => setActiveSource(source)}
                                  title={source.text}
                                >
                                  ↗ {source.text} <small>p.{source.page}</small>
                                </button>
                              ))}
                              {field.sources.length === 0 &&
                                field.uncertainty !== "MISSING" && (
                                  <span className="no-ref">
                                    No source region available
                                  </span>
                                )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
              {result.validation.flaggedFields.length > 0 && (
                <div className="flags">
                  <h3>Safety review flags</h3>
                  {result.validation.flaggedFields.map((flag, i) => (
                    <div
                      className={`flag ${flag.critical ? "flag-critical" : ""}`}
                      key={`${flag.path}-${flag.reasonCode}-${i}`}
                    >
                      <span className="flag-mark">!</span>
                      <div>
                        <strong>
                          {flag.path
                            .replace("medications[0].", "")
                            .replaceAll(".", " ")}{" "}
                          · {flag.reasonCode.replaceAll("_", " ")}
                        </strong>
                        <p>{flag.explanation}</p>
                      </div>
                    </div>
                  ))}
                  <p className="next-action">
                    <b>Next action</b>
                    <span>
                      {result.validation.requiredNextAction.replaceAll(
                        "_",
                        " ",
                      )}
                    </span>
                  </p>
                </div>
              )}
              {identity.role === "PRESCRIBER" &&
                prescriptionId &&
                currentVersionId &&
                (state === "ABSTAINED" || state === "NEEDS_REVIEW") && (
                  <form
                    className="clarification-panel"
                    onSubmit={(event) => void submitClarification(event)}
                  >
                    <div className="clarification-heading">
                      <div>
                        <span className="step">04</span>
                        <h3>Prescriber clarification</h3>
                      </div>
                      <span className="demo-role-chip">
                        SIMULATED PRESCRIBER
                      </span>
                    </div>
                    <p className="clarification-intro">
                      Record an explicit correction or clarification. MEDORA
                      will re-run its structural safety checks; this does not
                      approve the prescription.
                    </p>
                    <p className="clarification-version">
                      Submitting against version {versionNumber} ·{" "}
                      {currentVersionId}
                    </p>
                    <label
                      className="auth-label"
                      htmlFor="clarification-operation"
                    >
                      Operation
                    </label>
                    <select
                      id="clarification-operation"
                      value={clarificationOperation}
                      onChange={(event) =>
                        setClarificationOperation(
                          event.target.value as typeof clarificationOperation,
                        )
                      }
                    >
                      <option value="MISSING_OR_AMBIGUOUS">
                        Clarify missing or ambiguous information
                      </option>
                      <option value="EXTRACTION_CORRECTION">
                        Correct an extraction error
                      </option>
                    </select>
                    <div className="clarification-fields">
                      {medications.map((medication, medicationIndex) =>
                        fields.map(([field, label]) => {
                          const key = `${medicationIndex}:${field}`;
                          const originalValue =
                            medication[field].value ?? "Not extracted";
                          return (
                            <label className="clarification-field" key={key}>
                              <span>{`Medication ${medicationIndex + 1} · ${label}`}</span>
                              <small>
                                Original extraction: {originalValue}
                              </small>
                              <input
                                value={clarificationValues[key] ?? ""}
                                onChange={(event) =>
                                  setClarificationValues((current) => ({
                                    ...current,
                                    [key]: event.target.value,
                                  }))
                                }
                                placeholder="Enter only what the prescriber explicitly confirmed"
                                maxLength={500}
                              />
                            </label>
                          );
                        }),
                      )}
                    </div>
                    <label
                      className="auth-label"
                      htmlFor="clarification-reason"
                    >
                      Reason for clarification
                    </label>
                    <textarea
                      id="clarification-reason"
                      required
                      minLength={3}
                      maxLength={1000}
                      value={clarificationReason}
                      onChange={(event) =>
                        setClarificationReason(event.target.value)
                      }
                    />
                    <label
                      className="auth-label"
                      htmlFor="clarification-evidence"
                    >
                      Evidence type
                    </label>
                    <select
                      id="clarification-evidence"
                      value={clarificationEvidence}
                      onChange={(event) =>
                        setClarificationEvidence(event.target.value)
                      }
                    >
                      <option value="PRESCRIBER_CONFIRMATION">
                        Prescriber confirmation
                      </option>
                      <option value="PRESCRIPTION_IMAGE">
                        Prescription image reference
                      </option>
                      <option value="SUPPORTING_DOCUMENT">
                        Supporting document
                      </option>
                    </select>
                    <label
                      className="auth-label"
                      htmlFor="clarification-reference"
                    >
                      Supporting reference ID (optional)
                    </label>
                    <input
                      id="clarification-reference"
                      maxLength={200}
                      value={clarificationReference}
                      onChange={(event) =>
                        setClarificationReference(event.target.value)
                      }
                    />
                    <p className="clarification-intro">
                      A reference ID is recorded as supplied; MEDORA does not
                      verify that the referenced document exists or is
                      authentic.
                    </p>
                    <button
                      className="primary-button"
                      disabled={
                        clarificationBusy ||
                        !Object.values(clarificationValues).some((value) =>
                          value.trim(),
                        )
                      }
                    >
                      {clarificationBusy
                        ? "Revalidating…"
                        : "Submit clarification and revalidate"}
                    </button>
                  </form>
                )}
              {identity.role === "PHARMACIST" &&
                prescriptionId &&
                currentVersionId &&
                state === "NEEDS_REVIEW" &&
                !pharmacistReviews.some(
                  (r) => r.versionId === currentVersionId,
                ) && (
                  <form
                    className="clarification-panel"
                    onSubmit={(e) => void submitPharmacistReview(e)}
                  >
                    <h3>Pharmacist prescription review</h3>
                    <p>
                      Simulated pharmacist account · Version {versionNumber} ·
                      No prescription instructions can be changed here.
                    </p>
                    <label className="auth-label">
                      Review outcome
                      <select
                        value={reviewOutcome}
                        onChange={(e) =>
                          setReviewOutcome(
                            e.target.value as typeof reviewOutcome,
                          )
                        }
                      >
                        <option value="REVIEWED">Reviewed</option>
                        <option value="CLARIFICATION_REQUIRED">
                          Clarification required
                        </option>
                        <option value="UNABLE_TO_VERIFY">
                          Unable to verify
                        </option>
                      </select>
                    </label>
                    {reviewOutcome !== "REVIEWED" && (
                      <label className="auth-label">
                        Reason (required)
                        <textarea
                          required
                          minLength={3}
                          maxLength={1000}
                          value={reviewReason}
                          onChange={(e) => setReviewReason(e.target.value)}
                        />
                      </label>
                    )}
                    <button className="primary-button">Record review</button>
                  </form>
                )}
              <div className="professional-note">
                <span>✳</span>
                <p>
                  <b>Professional review required</b>
                  <br />
                  This extraction is not approved. Verify it against the
                  original image.
                </p>
              </div>
              <p className="approval-placeholder">
                Approval and schedule generation are unavailable in this
                synthetic prototype.
              </p>
            </article>
          </section>
        )}
        {versions.length > 0 && (
          <section className="panel version-history">
            <div className="workflow-timeline">
              <h2>Complete workflow history</h2>
              <ol>
                {timeline.map((item) => (
                  <li key={item.key}>
                    <time dateTime={item.at}>
                      {new Date(item.at).toLocaleString()}
                    </time>
                    <strong>
                      {item.version === null
                        ? item.title
                        : `Version ${item.version} · ${item.title}`}
                    </strong>
                    <p>{item.detail}</p>
                  </li>
                ))}
              </ol>
            </div>
            <h2>Version history</h2>
            <div>
              {versions.map((version) => (
                <button
                  key={version.id}
                  className="text-button"
                  onClick={() => {
                    setResult(version.snapshot);
                  }}
                >{`${version.origin === "PROFESSIONAL_REVISION" ? "Prescriber revision" : "AI extraction"} · Version ${version.versionNumber} · ${new Date(version.createdAt).toLocaleString()}`}</button>
              ))}
            </div>
            {clarifications.length > 0 && (
              <div className="clarification-history">
                <h3>Clarification history</h3>
                {clarifications.map((record) => (
                  <article key={record.id}>
                    <strong>
                      {record.operationType.replaceAll("_", " ")} · simulated
                      prescriber · {record.safetyOutcome}
                    </strong>
                    <p>{record.reason}</p>
                    <p>
                      Evidence type: {record.evidenceType.replaceAll("_", " ")}
                      {record.supportingReferenceId
                        ? ` · Reference ID ${record.supportingReferenceId} (unverified)`
                        : ""}
                    </p>
                    <ul>
                      {record.changes.map((change, index) => (
                        <li
                          key={`${change.medicationIndex}-${change.field}-${index}`}
                        >
                          Medication {change.medicationIndex + 1} ·{" "}
                          {change.field}:{" "}
                          {change.previousValue ?? "Not extracted"} →{" "}
                          {change.proposedValue} ·{" "}
                          {change.provenance.replaceAll("_", " ")}
                        </li>
                      ))}
                    </ul>
                  </article>
                ))}
              </div>
            )}
            {pharmacistReviews.length > 0 && (
              <div className="clarification-history">
                <h3>Pharmacist review history</h3>
                {pharmacistReviews.map((r) => (
                  <article key={r.id}>
                    <strong>
                      Version{" "}
                      {versions.find((v) => v.id === r.versionId)
                        ?.versionNumber ?? "?"}{" "}
                      · {r.outcome.replaceAll("_", " ")}
                    </strong>
                    <p>
                      {r.actorId} · simulated ·{" "}
                      {new Date(r.createdAt).toLocaleString()}
                    </p>
                    {r.reason && <p>{r.reason}</p>}
                    {r.supportingReferenceId && (
                      <p>Reference {r.supportingReferenceId} · unverified</p>
                    )}
                  </article>
                ))}
              </div>
            )}
            {dispensingVerifications.length > 0 && (
              <div className="clarification-history">
                <h3>Dispensing verification history</h3>
                {dispensingVerifications.map((v) => (
                  <article key={v.id}>
                    <strong>
                      Version{" "}
                      {versions.find((x) => x.id === v.versionId)
                        ?.versionNumber ?? "?"}{" "}
                      · {v.outcome.replaceAll("_", " ")}
                      {v.outcome === "MISMATCH" ? " · ESCALATED" : ""}
                    </strong>
                    <p>
                      {v.actorId} · simulated ·{" "}
                      {new Date(v.createdAt).toLocaleString()}
                    </p>
                    <p>
                      {v.product.medicineName} · {v.product.manufacturer} ·{" "}
                      {v.product.strength} · {v.product.dosageForm} · quantity{" "}
                      {v.product.quantity}
                    </p>
                    {v.reason && <p>{v.reason}</p>}
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
        <footer>
          <span>
            MEDORA <i>·</i> Synthetic review environment
          </span>
          <span>
            Extraction support only <i>·</i> No medication schedule generated
          </span>
        </footer>
      </main>
    </div>
  );
}

const mount = document.getElementById("root");
if (mount)
  createRoot(mount).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
