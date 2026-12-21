[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](./LICENSE) **Open Source License: MIT**

# RelayDesk AI — Zero-Hold Service & Clinic Voice AI Dispatcher

**Twilio Voice AI Hackathon Submission · Track 1: The Voice AI Agent**  
Built natively on **Twilio `<Connect><ConversationRelay>`**, **Twilio Programmable Voice (`Calls.create`)**, **Twilio Programmable Messaging (`Messages.create`)**, and **Google Gemini 2.5 Flash**.

---

## Why Callers Actually Want to Talk to RelayDesk AI

Dental practices, urgent-care clinics, and field-service desks miss **35–42% of inbound calls** to hold music, rigid *"Press 1 for appointments"* IVR trees, or voicemail. First-generation AI voice bots made calling even more frustrating: they speak in 25-second monologues, break or talk over the caller when interrupted, hallucinate appointment times, and hang up without sending a confirmation receipt.

**RelayDesk AI (Clara)** fixes every one of those failure modes over a live full-duplex **Twilio ConversationRelay** WebSocket:

1. **Zero-Hold Sub-Second Turn Streaming:** Answers on ring 1 via `<Connect><ConversationRelay>`, transcribes speech with **Deepgram `nova-3-general`**, and streams concise spoken clauses (`15–28 words`, zero markdown bullets) token-by-token into **ElevenLabs (`UgBBYS2sOqTuMpoF3BR0`)** neural TTS (`{"type":"text","token":"...","last":false..true}`).
2. **Context-Aware Mid-Sentence Barge-In (`interrupt`):** When a caller jumps in mid-sentence (*"Sorry to interrupt — skip tomorrow morning and lock in 4:15 PM today instead!"*), RelayDesk aborts outbound token streaming in `<5ms` via `AbortController` **and truncates its own LLM conversation history to `utteranceUntilInterrupt`** — so Clara knows *exactly* which words the caller actually heard before interrupting.
3. **4 Real Mid-Call Clinical & Twilio Tools:**
   - `lookupCallerHistory()` — Identifies returning patients by E.164 Caller ID (`+14155550142`), surfacing preferred clinician, allergies, and recent chart notes on Turn 1.
   - `findOpenAppointmentSlots()` — Queries the live persistent schedule database across clinicians with zero hallucinated availability.
   - `confirmBookingAndSendSms()` — Atomically locks the chosen slot (preventing concurrent double-booking), generates confirmation code `RD-xxxx`, and dispatches an instant **Twilio Programmable SMS** while the caller is still on the line.
   - `routeUrgentEscalation()` — Detects red-flag emergencies (chest pain, shortness of breath, heavy bleeding) or DTMF keypad `0`, raises a `CRITICAL` operator alert, and emits ConversationRelay's official `{"type":"end","handoffData":"..."}` packet so `POST /twiml/connect-action` immediately bridges the on-call triage nurse via `<Dial>`.
4. **Zero-Friction Dual Judge Testing:**
   - **"Call My Phone Now" Hosted PSTN Trigger (`POST /api/call-judge`)**: Enter your phone number on the live web console to receive an immediate outbound call from Clara via `twilio.calls.create()`, protected by E.164 validation, passcode guard, and sliding-window IP rate limiting.
   - **In-Browser Live Voice Call Simulator**: Talk to Clara immediately in your browser over WebSocket (`/ws/conversation-relay`) using your microphone (Web Speech API) or one-click guided barge-in scenarios against the **exact same ConversationRelay state machine**.

---

## System Architecture

![RelayDesk AI System Architecture](./docs/architecture.png)

> Full protocol sequence diagrams and Twilio `ConversationRelay` compliance notes: **[ARCHITECTURE.md](./ARCHITECTURE.md)**

---

## Live Dispatch Console Screenshots

| Live Call & CRM Slot Lookup | Mid-Sentence Barge-In + Instant Twilio SMS |
| :---: | :---: |
| ![Live Call Console](./screenshots/01-live-call-dispatch-console.png) | ![Barge-In Truncation](./screenshots/02-barge-in-interruption-handling.png) |

| Live TwiML XML & WebSocket Wire Inspector | Red-Flag Urgent Triage & Nurse `<Dial>` Handoff |
| :---: | :---: |
| ![TwiML & Wire Inspector](./screenshots/03-twiml-and-websocket-wire-inspector.png) | ![Urgent Escalation Handoff](./screenshots/04-urgent-triage-escalation-handoff.png) |

---

## Official Twilio `ConversationRelay` Protocol Implementation

### 1. Inbound & Outbound TwiML (`POST /twiml/inbound` & `POST /twiml/outbound`)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="https://your-domain.up.railway.app/twiml/connect-action">
    <ConversationRelay
      url="wss://your-domain.up.railway.app/ws/conversation-relay"
      welcomeGreeting="Northstar Clinic dispatch, this is Clara. How can I help you today?"
      welcomeGreetingInterruptible="any"
      language="en-US"
      ttsProvider="ElevenLabs"
      voice="UgBBYS2sOqTuMpoF3BR0"
      transcriptionProvider="Deepgram"
      speechModel="nova-3-general"
      interruptible="true"
      interruptSensitivity="medium"
      dtmfDetection="true"
      hints="RelayDesk,Northstar Clinic,Dr. Maya Lin,Dr. Marcus Vance,Elena Rostova,crown,toothache,urgent care,reschedule">
      <Parameter name="dispatchDirection" value="inbound"/>
      <Parameter name="callerPhone" value="+14155550142"/>
    </ConversationRelay>
  </Connect>
</Response>
```

### 2. Full-Duplex WebSocket Contract (`WSS /ws/conversation-relay`)

- **Inbound frames handled:** `setup` (including `connectionType: "reconnect"` session continuity), `prompt` (interim & `last: true` finalized utterances), `interrupt` (`utteranceUntilInterrupt` + `durationUntilInterruptMs`), `dtmf` (`0` for immediate nurse escalation, `1` for slot confirmation), `info`, and `error`.
- **Strict outbound schema compliance:** Outbound `text` frames strictly emit only valid Twilio ConversationRelay properties (`type`, `token`, `last`, `interruptible`, `preemptible`) with preserved inter-word whitespace — preventing Twilio Error `64107` malformed-message rejections.
- **Seamless `<Connect action>` Live Nurse Bridge:** When `routeUrgentEscalation` emits `{"type":"end","handoffData":"{\"reasonCode\":\"urgent-escalation\",...}"}`, Twilio invokes `POST /twiml/connect-action`, returning `<Response><Say>...</Say><Dial>+18445550111</Dial></Response>`.

---

## Quickstart (Local & Production)

### 1. Install & Configure

```bash
git clone <YOUR_PUBLIC_REPO_URL>
cd 04-twilio-voice-ai
npm install
cp .env.example .env
```

Edit `.env` with your credentials (note: the app also runs out-of-the-box in zero-key deterministic clinical sandbox mode for instant local evaluation and CI tests):

```env
PORT=3000
PUBLIC_BASE_URL=https://your-ngrok-or-railway-domain.app
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_twilio_auth_token
TWILIO_PHONE_NUMBER=+18445550199
ON_CALL_ESCALATION_NUMBER=+18445550111
JUDGE_CALL_PASSCODE=TWILIO2027
GEMINI_API_KEY=your_gemini_api_key
```

### 2. Run Automated Integration Tests (`100% Passing`)

```bash
npm test
```

Spins up an isolated Express + dual-WebSocket server, validates `<Connect><ConversationRelay>` TwiML XML, verifies `<Dial>` urgent handoff TwiML, runs a full multi-turn WebSocket `setup -> prompt -> tool-call -> mid-stream interrupt -> prompt -> booking + SMS` conversation, verifies atomic double-booking protection, tests DTMF `0` escalation, verifies `applicationReconnect` session continuity, and tests `POST /api/call-judge` rate-limiting & passcode guards.

### 3. Build & Start Unified Full-Stack Server

```bash
npm run build
npm start
```

Open **`http://localhost:3000`** to access the **Live Dispatch Console**, trigger an outbound PSTN call to your phone, or talk directly to Clara in your browser!

### 4. Wire Your Twilio Phone Number (60 Seconds)

1. Expose port `3000` publicly via Railway, Render, or `ngrok http 3000` and set `PUBLIC_BASE_URL` in `.env`.
2. In **Twilio Console -> Develop -> ConversationRelay**, accept the AI/ML Features Addendum.
3. In **Twilio Console -> Phone Numbers -> Manage -> Active Numbers**, select your Twilio Voice number and set **"A call comes in" -> Webhook (HTTP POST)** to:
   ```text
   https://<YOUR_PUBLIC_BASE_URL>/twiml/inbound
   ```
4. Dial your Twilio number or enter your phone number in the **"Call my phone now"** card on the web console!

---

## Repository Structure

```text
04-twilio-voice-ai/
├── LICENSE                         # MIT Open Source License
├── README.md                       # Documentation & Twilio wiring guide
├── ARCHITECTURE.md                 # Sequence diagrams & protocol compliance
├── DEVPOST-SUBMISSION.md           # Complete Devpost submission & deployment checklist
├── .env.example                    # Documented Twilio + Gemini configuration
├── server/
│   ├── index.ts                    # Production HTTP + Dual-WebSocket entrypoint
│   ├── app.ts                      # Express routes, /twiml/*, /api/call-judge, WS upgrade router
│   ├── config.ts                   # Typed configuration & wss:// URL resolver
│   ├── twiml.ts                    # Official <Connect><ConversationRelay> & <Dial> TwiML builders
│   ├── conversationRelay.ts        # Full ConversationRelay state machine & barge-in truncator
│   ├── brain.ts                    # Gemini 2.5 Flash streaming tool-caller + clinical NLU fallback
│   ├── tools.ts                    # 4 mid-call action tools + Twilio Programmable SMS sender
│   └── store.ts                    # Atomic persistent schedule, CRM, SMS & triage store
├── web/
│   ├── App.tsx                     # React 19 Live Dispatch Console + Browser Voice Simulator
│   ├── styles.css                  # Design-token CSS workbench (WCAG AA, 0 sloplint warnings)
│   └── types.ts                    # Shared UI telemetry & protocol wire types
├── tests/
│   └── conversation-relay.test.ts  # 8 end-to-end HTTP + WebSocket integration tests
├── docs/
│   ├── architecture.svg            # Vector system architecture blueprint
│   └── architecture.png            # 1920x1080 rendered architecture diagram
├── screenshots/                    # 4 1920x1080 live UI screenshots
└── Twilio_RelayDesk_VoiceAI_Demo.mp4 # 130-second 1080p 30fps live call demo video
```

---

## License

Released under the **[MIT License](./LICENSE)**.
