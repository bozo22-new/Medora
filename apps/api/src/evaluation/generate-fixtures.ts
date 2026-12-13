import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import { syntheticPrescriptionSamples } from "./fixtures.js";

const outputRoot = resolve(
  process.cwd(),
  "../../data/synthetic/prescription-intelligence",
);

function escapeXml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function renderSvg(sample: (typeof syntheticPrescriptionSamples)[number]) {
  const margin = Math.round(sample.width * 0.07);
  const fontSize = Math.max(
    15,
    Math.round(sample.width * (sample.layout === "compact" ? 0.021 : 0.026)),
  );
  const rowHeight = Math.round(
    sample.height / (sample.layout === "compact" ? 14 : 10.5),
  );
  const textColor = sample.quality === "low-contrast" ? "#bcbcbc" : "#202020";
  const family =
    sample.style === "script-style"
      ? "Comic Sans MS, cursive"
      : "Arial, sans-serif";
  const style = sample.style === "script-style" ? 'font-style="italic"' : "";
  const rows = sample.lines.map((line, index) => {
    const y = Math.round(sample.height * 0.23) + index * rowHeight;
    const x =
      margin +
      (sample.layout === "two-column" && index % 2
        ? Math.round(sample.width * 0.48)
        : 0);
    if (line.label === "Medicine" && line.value.startsWith("[unreadable")) {
      const markX = x + fontSize * 5;
      return `<text x="${x}" y="${y}" fill="${textColor}" font-size="${fontSize}" font-family="${family}" ${style}>Medicine:</text><path d="M ${markX} ${y - 16} q 18 -16 34 3 t 40 -1 t 38 2 t 42 -2 t 38 1" stroke="#202020" stroke-width="4" fill="none" stroke-linecap="round"/>`;
    }
    const lineText = `${line.label}: ${line.value}`;
    return `<text x="${x}" y="${y}" fill="${textColor}" font-size="${fontSize}" font-family="${family}" ${style}>${escapeXml(lineText)}</text>`;
  });
  const content = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${sample.width}" height="${sample.height}" viewBox="0 0 ${sample.width} ${sample.height}">
      <defs><filter id="soft-blur"><feGaussianBlur stdDeviation="4.5"/></filter></defs>
      <rect width="100%" height="100%" fill="white"/>
      <text x="${margin}" y="${Math.round(sample.height * 0.11)}" fill="#53665c" font-size="${Math.max(14, Math.round(fontSize * 0.72))}" font-family="Arial, sans-serif">SYNTHETIC TEST ONLY · NOT A PRESCRIPTION</text>
      <g ${sample.quality === "blurred" ? 'filter="url(#soft-blur)"' : ""} ${sample.layout === "rotated" ? `transform="rotate(1.2 ${sample.width / 2} ${sample.height / 2})"` : ""}>${rows.join("\n")}</g>
    </svg>`;
  return content;
}

export async function generateSyntheticFixtures() {
  await mkdir(outputRoot, { recursive: true });
  const imageHashes = new Map<string, string>();
  for (const sample of syntheticPrescriptionSamples) {
    const splitDirectory = resolve(outputRoot, sample.split);
    await mkdir(splitDirectory, { recursive: true });
    const svg = renderSvg(sample);
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    const imagePath = resolve(splitDirectory, `${sample.id}.png`);
    await writeFile(imagePath, png);
    imageHashes.set(
      sample.id,
      createHash("sha256")
        .update(await readFile(imagePath))
        .digest("hex"),
    );
  }

  const manifest = syntheticPrescriptionSamples.map((sample) => ({
    ...sample,
    image: `${sample.split}/${sample.id}.png`,
    sha256: imageHashes.get(sample.id),
    groundTruthText: [
      "SYNTHETIC TEST ONLY NOT A PRESCRIPTION",
      ...sample.lines.map((line) =>
        line.value.startsWith("[unreadable")
          ? `${line.label}:`
          : `${line.label}: ${line.value}`,
      ),
    ].join("\n"),
  }));
  await writeFile(
    resolve(outputRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  return manifest;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const manifest = await generateSyntheticFixtures();
  console.log(
    `Generated ${manifest.length} labelled synthetic image fixtures.`,
  );
}
