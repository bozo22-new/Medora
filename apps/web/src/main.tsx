import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  PipelineResponse,
  PrescriptionExtraction,
  SourceReference,
} from "@medora/contracts";
import { PipelineResponseSchema } from "@medora/contracts";
import {
  imageAspectRatio,
  sourceBoxPercent,
  stateFromOutcome,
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
};

export function App() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [result, setResult] = useState<PipelineResult | null>(null);
  const [state, setState] = useState<UiState>("UPLOADED");
  const [error, setError] = useState("");
  const [activeSource, setActiveSource] = useState<SourceReference | null>(
    null,
  );
  const [dragging, setDragging] = useState(false);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  function choose(candidate?: File) {
    setError("");
    setResult(null);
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
        headers: { "X-Medora-Synthetic-Data": "true" },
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
        const code =
          typeof body === "object" &&
          body !== null &&
          "error" in body &&
          typeof body.error === "string"
            ? body.error
            : undefined;
        throw new Error(uploadErrorMessage(code));
      }
      const parsed = PipelineResponseSchema.safeParse(body);
      if (!parsed.success)
        throw new Error(
          "The MEDORA API returned incomplete or invalid review data.",
        );
      const output = parsed.data;
      setResult(output);
      setState(stateFromOutcome(output.validation.overallStatus));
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

  const extraction: PrescriptionExtraction | null =
    result?.validation.extraction ?? null;
  const medications = extraction?.medications ?? [];
  const activeStyle =
    activeSource && result
      ? sourceBoxPercent(activeSource, result.imageQuality)
      : null;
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
          <span className="avatar">PR</span>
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
                                  ? "SOURCE MATCHED"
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
              <div className="professional-note">
                <span>✳</span>
                <p>
                  <b>Professional review required</b>
                  <br />
                  This extraction is not approved. Verify it against the
                  original image.
                </p>
              </div>
              <button className="approval-placeholder" disabled>
                Approval and schedules are not available
              </button>
            </article>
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
