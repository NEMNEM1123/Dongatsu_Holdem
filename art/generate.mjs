/**
 * draw.js의 그림을 web/public/art/*.webp 로 저장한다.  실행: node art/generate.mjs
 * 설치된 Chrome(또는 Edge)을 화면 없이 띄워 쓴다. 다른 경로면 CHROME 환경 변수로 알려준다.
 * 만든 이미지는 저장소에 넣으므로, 그림을 고칠 때만 다시 실행하면 된다.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const out = join(here, "../web/public/art");
const chrome = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
].find((path) => path && existsSync(path));
if (!chrome) throw new Error("Chrome을 찾지 못했습니다. CHROME 환경 변수에 실행 파일 경로를 넣으세요");

const PORT = 9347;
const profile = mkdtempSync(join(tmpdir(), "art-"));
const browser = spawn(chrome, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let target;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(250);
  target = await fetch(`http://127.0.0.1:${PORT}/json`)
    .then((r) => r.json())
    .then((list) => list.find((t) => t.type === "page"), () => null);
}
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => (socket.onopen = resolve));
let id = 0;
const waiting = new Map();
socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  waiting.get(message.id)?.(message);
};
const evaluate = async (expression) => {
  const reply = await new Promise((resolve) => {
    waiting.set(++id, resolve);
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
  });
  if (reply.result.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails.exception));
  return reply.result.result.value;
};

try {
  await evaluate(readFileSync(join(here, "draw.js"), "utf8"));
  mkdirSync(out, { recursive: true });
  let total = 0;
  for (const name of await evaluate("window.ART.map(([n]) => n)")) {
    const data = Buffer.from((await evaluate(`window.renderArt(${JSON.stringify(name)})`)).split(",")[1], "base64");
    writeFileSync(join(out, `${name}.webp`), data);
    total += data.length;
    console.log(`${name}.webp ${(data.length / 1024).toFixed(0)} KB`);
  }
  console.log(`합계 ${(total / 1024).toFixed(0)} KB`);
} finally {
  socket.close();
  browser.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
