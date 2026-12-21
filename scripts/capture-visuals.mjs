import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createRelayDeskServer } from '../dist/server/app.js';

const ROOT = process.cwd();
const SCREENSHOTS_DIR = path.join(ROOT, 'screenshots');
const DOCS_DIR = path.join(ROOT, 'docs');
const VIDEO_STILLS_DIR = path.join(ROOT, 'video-build', 'stills');

fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
fs.mkdirSync(DOCS_DIR, { recursive: true });
fs.mkdirSync(VIDEO_STILLS_DIR, { recursive: true });

async function main() {
  const tempStore = path.join(os.tmpdir(), `relaydesk-capture-${Date.now()}.json`);
  const serverInstance = createRelayDeskServer({
    port: 0,
    publicBaseUrl: 'https://relaydesk-voice-ai.up.railway.app',
    twilioPhoneNumber: '+18445550199',
    onCallEscalationNumber: '+18445550111',
    judgeCallPasscode: 'TWILIO2027',
    geminiApiKey: '',
    storeFilePath: tempStore,
    tokenStreamDelayMs: 26,
  });

  const port = await serverInstance.start(0);
  const appUrl = `http://localhost:${port}`;

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
  });

  try {
    // 1. Render docs/architecture.svg -> docs/architecture.png (1920x1080)
    const svgPage = await context.newPage();
    const svgContent = fs.readFileSync(path.join(DOCS_DIR, 'architecture.svg'), 'utf-8');
    await svgPage.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:#090c11;overflow:hidden;">${svgContent}</body></html>`,
      { waitUntil: 'load' }
    );
    await svgPage.screenshot({
      path: path.join(DOCS_DIR, 'architecture.png'),
      fullPage: false,
    });
    fs.copyFileSync(
      path.join(DOCS_DIR, 'architecture.png'),
      path.join(VIDEO_STILLS_DIR, 'arch-diagram.png')
    );
    await svgPage.close();
    console.log('Rendered docs/architecture.png (1920x1080)');

    // 2. Open Live Dispatch Console
    const page = await context.newPage();
    await page.goto(appUrl, { waitUntil: 'networkidle' });
    await page.waitForTimeout(500);

    // Save clean standby frame for video intro transition
    await page.screenshot({
      path: path.join(VIDEO_STILLS_DIR, '00-console-standby.png'),
    });

    // Scenario 1: Returning patient Jordan Alvarez asks for same-day crown slots
    await page.getByRole('button', { name: /1\. Ask same-day crown slots/i }).click();
    await page.waitForTimeout(1100);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, '01-live-call-dispatch-console.png'),
    });
    fs.copyFileSync(
      path.join(SCREENSHOTS_DIR, '01-live-call-dispatch-console.png'),
      path.join(VIDEO_STILLS_DIR, '01-turn1-slots-offered.png')
    );
    console.log('Captured screenshots/01-live-call-dispatch-console.png');

    // Scenario 2: Mid-sentence barge-in + instant booking Today at 4:15 PM + Twilio SMS confirmation
    await page.getByRole('button', { name: /2\. Mid-sentence barge-in/i }).click();
    // Capture mid-barge-in moment right after interrupt fires!
    await page.waitForTimeout(210);
    await page.screenshot({
      path: path.join(VIDEO_STILLS_DIR, '02a-mid-barge-in-flash.png'),
    });
    // Wait for pivot booking & SMS dispatch to complete
    await page.waitForTimeout(1350);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, '02-barge-in-interruption-handling.png'),
    });
    fs.copyFileSync(
      path.join(SCREENSHOTS_DIR, '02-barge-in-interruption-handling.png'),
      path.join(VIDEO_STILLS_DIR, '02b-booked-and-sms.png')
    );
    console.log('Captured screenshots/02-barge-in-interruption-handling.png');

    // Scenario 3: Trigger Judge "Call my phone now" + open TwiML & WebSocket Wire Inspector
    await page.getByRole('button', { name: /^Call my phone now$/i }).click();
    await page.waitForTimeout(300);
    await page.getByRole('tab', { name: /TwiML & WS frames/i }).click();
    await page.waitForTimeout(350);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, '03-twiml-and-websocket-wire-inspector.png'),
    });
    fs.copyFileSync(
      path.join(SCREENSHOTS_DIR, '03-twiml-and-websocket-wire-inspector.png'),
      path.join(VIDEO_STILLS_DIR, '03-twiml-wire-inspector.png')
    );
    console.log('Captured screenshots/03-twiml-and-websocket-wire-inspector.png');

    // Switch back to live call transcript & trigger Scenario 4: Red-Flag Urgent Clinical Escalation -> Live Nurse <Dial>
    await page.getByRole('tab', { name: /Live call transcript/i }).click();
    await page.waitForTimeout(200);
    await page.getByRole('button', { name: /3\. Urgent red-flag nurse handoff/i }).click();
    await page.waitForTimeout(1200);
    await page.screenshot({
      path: path.join(SCREENSHOTS_DIR, '04-urgent-triage-escalation-handoff.png'),
    });
    fs.copyFileSync(
      path.join(SCREENSHOTS_DIR, '04-urgent-triage-escalation-handoff.png'),
      path.join(VIDEO_STILLS_DIR, '04-urgent-escalation.png')
    );
    console.log('Captured screenshots/04-urgent-triage-escalation-handoff.png');
  } finally {
    await browser.close();
    await serverInstance.stop();
    try {
      if (fs.existsSync(tempStore)) fs.unlinkSync(tempStore);
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
