export interface SyntheticPrescriptionSample {
  id: string;
  split: "train" | "held-out";
  category:
    | "clear-printed"
    | "clear-script-style"
    | "low-contrast"
    | "low-resolution"
    | "ambiguous-strength"
    | "missing-frequency-duration"
    | "unreadable-name"
    | "blurred"
    | "conflicting-candidates";
  layout?: "standard" | "compact" | "two-column" | "rotated";
  width: number;
  height: number;
  style: "printed" | "script-style";
  quality?: "low-contrast" | "blurred";
  lines: Array<{ label: string; value: string }>;
  expectedCritical: Record<
    "name" | "strength" | "dose" | "frequency" | "duration",
    { status: "CLEAR" | "MISSING" | "AMBIGUOUS" | "UNREADABLE"; value?: string }
  >;
}

const clearCritical = {
  name: { status: "CLEAR", value: "SYNTHETIC MEDICATION ALPHA" },
  strength: { status: "CLEAR", value: "SYNTHETIC STRENGTH ALPHA" },
  dose: { status: "CLEAR", value: "SYNTHETIC DOSE ALPHA" },
  frequency: { status: "CLEAR", value: "SYNTHETIC FREQUENCY ALPHA" },
  duration: { status: "CLEAR", value: "SYNTHETIC DURATION ALPHA" },
} as const;

const clearLines = [
  { label: "Medicine", value: clearCritical.name.value },
  { label: "Strength", value: clearCritical.strength.value },
  { label: "Dose", value: clearCritical.dose.value },
  { label: "Frequency", value: clearCritical.frequency.value },
  { label: "Duration", value: clearCritical.duration.value },
  { label: "Route", value: "SYNTHETIC ROUTE ALPHA" },
  { label: "Food instructions", value: "SYNTHETIC FOOD NOTE ALPHA" },
];

export const syntheticPrescriptionSamples: SyntheticPrescriptionSample[] = [
  {
    id: "clear-printed-train",
    split: "train",
    category: "clear-printed",
    width: 1200,
    height: 900,
    style: "printed",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "clear-script-style-train",
    split: "train",
    category: "clear-script-style",
    width: 1200,
    height: 900,
    style: "script-style",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "low-contrast-train",
    split: "train",
    category: "low-contrast",
    width: 1200,
    height: 900,
    style: "printed",
    quality: "low-contrast",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "low-resolution-train",
    split: "train",
    category: "low-resolution",
    width: 560,
    height: 420,
    style: "printed",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "ambiguous-strength-train",
    split: "train",
    category: "ambiguous-strength",
    width: 1200,
    height: 900,
    style: "printed",
    lines: [
      ...clearLines.filter((line) => line.label !== "Strength"),
      { label: "Strength", value: "50 mg OR 500 mg (synthetic ambiguity)" },
    ],
    expectedCritical: {
      ...clearCritical,
      strength: { status: "AMBIGUOUS" },
    },
  },
  {
    id: "missing-frequency-duration-train",
    split: "train",
    category: "missing-frequency-duration",
    width: 1200,
    height: 900,
    style: "printed",
    lines: clearLines.filter(
      (line) => line.label !== "Frequency" && line.label !== "Duration",
    ),
    expectedCritical: {
      ...clearCritical,
      frequency: { status: "MISSING" },
      duration: { status: "MISSING" },
    },
  },
  {
    id: "unreadable-name-heldout",
    split: "held-out",
    category: "unreadable-name",
    width: 1200,
    height: 900,
    style: "printed",
    lines: [
      ...clearLines.filter((line) => line.label !== "Medicine"),
      { label: "Medicine", value: "[unreadable synthetic mark]" },
    ],
    expectedCritical: {
      ...clearCritical,
      name: { status: "UNREADABLE" },
    },
  },
  {
    id: "blurred-heldout",
    split: "held-out",
    category: "blurred",
    width: 1200,
    height: 900,
    style: "printed",
    quality: "blurred",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "conflicting-candidates-heldout",
    split: "held-out",
    category: "conflicting-candidates",
    width: 1200,
    height: 900,
    style: "printed",
    lines: [
      ...clearLines.filter((line) => line.label !== "Frequency"),
      {
        label: "Frequency candidates",
        value: "SYNTHETIC FREQUENCY A OR SYNTHETIC FREQUENCY B",
      },
    ],
    expectedCritical: {
      ...clearCritical,
      frequency: { status: "AMBIGUOUS" },
    },
  },
  {
    id: "clear-printed-heldout",
    split: "held-out",
    category: "clear-printed",
    width: 1200,
    height: 900,
    style: "printed",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
];

// Additional deterministic, synthetic-only cases. They are generated separately
// from the initial seed set so all fixture content remains visibly labelled.
const addedCases: Array<{
  id: string;
  split: "train" | "held-out";
  category: SyntheticPrescriptionSample["category"];
  style?: "printed" | "script-style";
  quality?: "low-contrast" | "blurred";
  width?: number;
  height?: number;
  layout?: SyntheticPrescriptionSample["layout"];
  lines: SyntheticPrescriptionSample["lines"];
  expectedCritical: SyntheticPrescriptionSample["expectedCritical"];
}> = [
  {
    id: "printed-compact-train",
    split: "train",
    category: "clear-printed",
    layout: "compact",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "printed-two-column-train",
    split: "train",
    category: "clear-printed",
    layout: "two-column",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "printed-rotated-train",
    split: "train",
    category: "clear-printed",
    layout: "rotated",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "script-simulated-train",
    split: "train",
    category: "clear-script-style",
    style: "script-style",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "script-simulated-heldout",
    split: "held-out",
    category: "clear-script-style",
    style: "script-style",
    layout: "compact",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "low-contrast-heldout",
    split: "held-out",
    category: "low-contrast",
    quality: "low-contrast",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "low-resolution-heldout",
    split: "held-out",
    category: "low-resolution",
    width: 560,
    height: 420,
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "ambiguous-strength-heldout",
    split: "held-out",
    category: "ambiguous-strength",
    lines: [
      ...clearLines.filter((line) => line.label !== "Strength"),
      { label: "Strength", value: "50 mg OR 500 mg (synthetic ambiguity)" },
    ],
    expectedCritical: { ...clearCritical, strength: { status: "AMBIGUOUS" } },
  },
  {
    id: "missing-frequency-train",
    split: "train",
    category: "missing-frequency-duration",
    lines: clearLines.filter((line) => line.label !== "Frequency"),
    expectedCritical: { ...clearCritical, frequency: { status: "MISSING" } },
  },
  {
    id: "missing-duration-heldout",
    split: "held-out",
    category: "missing-frequency-duration",
    lines: clearLines.filter((line) => line.label !== "Duration"),
    expectedCritical: { ...clearCritical, duration: { status: "MISSING" } },
  },
  {
    id: "conflicting-frequency-train",
    split: "train",
    category: "conflicting-candidates",
    lines: [
      ...clearLines,
      {
        label: "Second frequency instruction",
        value: "SYNTHETIC FREQUENCY B (conflicts with above)",
      },
    ],
    expectedCritical: { ...clearCritical, frequency: { status: "AMBIGUOUS" } },
  },
  {
    id: "blurred-heldout-2",
    split: "held-out",
    category: "blurred",
    quality: "blurred",
    lines: clearLines,
    expectedCritical: clearCritical,
  },
  {
    id: "unreadable-name-train",
    split: "train",
    category: "unreadable-name",
    lines: [
      ...clearLines.filter((line) => line.label !== "Medicine"),
      { label: "Medicine", value: "[unreadable synthetic mark]" },
    ],
    expectedCritical: { ...clearCritical, name: { status: "UNREADABLE" } },
  },
];

syntheticPrescriptionSamples.push(
  ...addedCases.map((sample) => {
    const { layout, ...fields } = sample;
    return {
      width: 1200,
      height: 900,
      style: "printed" as const,
      ...fields,
      ...(layout ? { layout } : {}),
    };
  }),
);
