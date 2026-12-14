import { hashDemoPassword } from "./demo-auth.js";

if (!process.stdin.isTTY || !process.stdin.setRawMode) {
  throw new Error(
    "Run this command in an interactive terminal so the password can be entered without echo.",
  );
}

process.stdout.write("Enter a demo password (input hidden): ");
process.stdin.setRawMode(true);
process.stdin.resume();
let password = "";
process.stdin.on("data", async (chunk: Buffer) => {
  for (const character of chunk.toString("utf8")) {
    if (character === "\u0003") {
      process.stdin.setRawMode(false);
      process.exit(1);
    }
    if (character === "\r" || character === "\n") {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdout.write(`\n${await hashDemoPassword(password)}\n`);
      password = "";
      process.exit(0);
    }
    if (character === "\u007f" || character === "\b")
      password = password.slice(0, -1);
    else password += character;
  }
});
