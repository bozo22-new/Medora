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
  return {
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
}
function mockApi(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
    ),
  );
}
function file() {
  return new File([new Uint8Array([1, 2, 3])], "synthetic.png", {
    type: "image/png",
  });
}

describe("rendered prescription workflow", () => {
  it("supports file selection, preview, multiple medication review, citations and abstention", async () => {
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:synthetic"),
      revokeObjectURL: vi.fn(),
    });
    mockApi(response("ABSTAINED"));
    render(<App />);
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    expect(await screen.findByText("synthetic.png")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect(await screen.findByText("Medication 2")).toBeTruthy();
    expect(screen.getByText("SYNTHETIC MED B")).toBeTruthy();
    expect(screen.getByText("ABSTAINED")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /50 mg \/ 500 mg/i }));
    expect(document.querySelector(".source-box")).toBeTruthy();
    expect(screen.getByText("ABSTAINED")).toBeTruthy();
  });
  it("supports drag-and-drop and displays API upload errors", async () => {
    mockApi({ error: "IMAGE_NOT_IN_SYNTHETIC_FIXTURE_SET" }, 400);
    render(<App />);
    const drop = screen.getByRole("button", {
      name: /drop a synthetic image/i,
    });
    fireEvent.drop(drop, { dataTransfer: { files: [file()] } });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /only medora's labelled synthetic sample/i,
    );
  });
  it("handles non-JSON responses without exposing a parse exception", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("bad", { status: 502 })),
    );
    render(<App />);
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [file()] },
    });
    fireEvent.click(screen.getByRole("button", { name: /start extraction/i }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /invalid response/i,
    );
  });
  it("rejects malformed pipeline payloads instead of rendering them", async () => {
    mockApi({ validation: { overallStatus: "APPROVED" } });
    render(<App />);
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
    const input = document.querySelector("input[type=file]")!;
    fireEvent.change(input, { target: { files: [file()] } });
    expect((input as HTMLInputElement).value).toBe("");
    view.unmount();
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:unmount"));
  });
});
