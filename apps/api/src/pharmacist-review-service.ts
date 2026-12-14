import {
  DemoIdentitySchema,
  PharmacistReviewInputSchema,
} from "@medora/contracts";
import type { PharmacistReviewInput } from "@medora/contracts";
import {
  PrescriptionConflictError,
  type PrescriptionRepository,
} from "./repositories.js";

export class PharmacistReviewService {
  constructor(
    private readonly repository: PrescriptionRepository,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}
  submit(prescriptionId: string, input: PharmacistReviewInput, actor: unknown) {
    const identity = DemoIdentitySchema.safeParse(actor);
    if (
      !identity.success ||
      identity.data.role !== "PHARMACIST" ||
      identity.data.demo !== true
    )
      throw new Error("PHARMACIST_ROLE_REQUIRED");
    const parsed = PharmacistReviewInputSchema.safeParse(input);
    if (!parsed.success) throw new Error("INVALID_PHARMACIST_REVIEW");
    const detail = this.repository.detail(prescriptionId);
    if (!detail?.currentVersion)
      throw new PrescriptionConflictError("Prescription/version unavailable.");
    return this.repository.pharmacistReviews.submit({
      prescriptionId,
      versionId: parsed.data.expectedVersionId,
      actorId: `demo:${identity.data.username}`,
      outcome: parsed.data.outcome,
      ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
      ...(parsed.data.supportingReferenceId
        ? { supportingReferenceId: parsed.data.supportingReferenceId }
        : {}),
      at: this.now(),
    });
  }
}
