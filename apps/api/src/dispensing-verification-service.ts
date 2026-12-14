import {
  DemoIdentitySchema,
  DispensingVerificationInputSchema,
} from "@medora/contracts";
import type { DispensingVerificationInput } from "@medora/contracts";
import {
  PrescriptionConflictError,
  type PrescriptionRepository,
} from "./repositories.js";
export class DispensingVerificationService {
  constructor(
    private readonly repository: PrescriptionRepository,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}
  submit(
    prescriptionId: string,
    input: DispensingVerificationInput,
    actor: unknown,
  ) {
    const who = DemoIdentitySchema.safeParse(actor);
    if (!who.success || who.data.role !== "PHARMACIST" || !who.data.demo)
      throw new Error("PHARMACIST_ROLE_REQUIRED");
    const parsed = DispensingVerificationInputSchema.safeParse(input);
    if (!parsed.success) throw new Error("INVALID_DISPENSING_VERIFICATION");
    if (!this.repository.detail(prescriptionId)?.currentVersion)
      throw new PrescriptionConflictError("Prescription unavailable.");
    return this.repository.dispensingVerifications.submit({
      prescriptionId,
      versionId: parsed.data.expectedVersionId,
      actorId: `demo:${who.data.username}`,
      outcome: parsed.data.outcome,
      product: parsed.data.product,
      ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
      ...(parsed.data.supportingReferenceId
        ? { supportingReferenceId: parsed.data.supportingReferenceId }
        : {}),
      at: this.now(),
    });
  }
}
