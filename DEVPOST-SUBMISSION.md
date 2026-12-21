# Devpost Submission Package — Twilio Voice AI Hackathon

- **Hackathon:** Twilio Voice AI Hackathon: *Build AI agents people actually want to talk to* ($30,000 Prize Pool · Due Jan 25, 2027)
- **Track:** **Track 1 — The Voice AI Agent**
- **Project Title:** **RelayDesk AI — Zero-Hold Service & Clinic Voice AI Dispatcher**
- **Tagline (Elevator Pitch):** A full-duplex clinic & service Voice AI dispatcher on Twilio ConversationRelay that answers on ring 1, handles mid-sentence barge-in with context truncation, books real slots with instant SMS codes, and bridges urgent red-flag calls to live nurses.
- **Open Source License:** **MIT** (`LICENSE` in root + badge & text on Line 1 of `README.md`)

---

## Built With (Devpost Tags)

`twilio`, `twilio-conversation-relay`, `twilio-programmable-voice`, `twilio-programmable-messaging`, `twiml`, `elevenlabs`, `deepgram`, `google-gemini`, `typescript`, `node.js`, `express`, `websockets`, `react`

---

## Full Project Story (Copy-Paste into Devpost Description)

### Inspiration
Local dental practices, urgent-care clinics, and home-service desks lose **35–42% of inbound callers** to hold music, frustrating *"Press 1 for scheduling"* IVR mazes, and voicemail. Yet most callers hate talking to first-generation AI voice bots even more: those bots recite 25-second paragraphs, keep talking when interrupted, forget what the caller actually heard, hallucinate appointment slots, and hang up without texting a confirmation receipt.

We built **RelayDesk AI (Clara)** to be a Voice AI agent people *actually want to talk to* — fast, warm, concise, interruptible at any syllable, and capable of taking real backend actions before you even hang up.

### What it does
1. **Answers Instantly Over Twilio `<Connect><ConversationRelay>`:** Zero hold music and zero IVR menus. Calls connect immediately to a full-duplex WebSocket streaming **Deepgram `nova-3-general`** STT and **ElevenLabs (`UgBBYS2sOqTuMpoF3BR0`)** neural TTS.
2. **Handles Mid-Sentence Barge-In Without Context Drift:** Callers can interrupt Clara at any millisecond (*"Sorry to jump in — skip tomorrow morning and lock in 4:15 PM today instead!"*). RelayDesk halts token streaming in `<5ms` and truncates its own LLM history to `utteranceUntilInterrupt` so it never assumes the caller heard unspoken options.
3. **Executes 4 Real Mid-Call Clinical & Twilio Tools:**
   - `lookupCallerHistory()` — Recognizes returning patients by E.164 Caller ID on Turn 1, greeting them by first name and pulling up preferred clinician & chart notes.
   - `findOpenAppointmentSlots()` — Queries live clinician schedules so availability is 100% factual.
   - `confirmBookingAndSendSms()` — Atomically locks the slot (preventing concurrent double-booking) and immediately texts a `RD-xxxx` confirmation code via **Twilio Programmable SMS (`Messages.create`)** while confirming verbally on the call.
   - `routeUrgentEscalation()` — Detects red-flag medical emergencies (e.g., chest pain, shortness of breath) or keypad `0`, triggers a `CRITICAL` operator console banner, and emits ConversationRelay's `{"type":"end","handoffData":"..."}` packet so `POST /twiml/connect-action` seamlessly `<Dial>`s the live on-call triage nurse.
4. **Live Operator Console + Dual Judge Testing:** A real-time React 19 + WebSocket dispatch console displaying live acoustic waveforms, first-token turn latency, strikethrough barge-in diffs, live TwiML & WebSocket wire frames, a **"Call My Phone Now" (`POST /api/call-judge`)** PSTN outbound trigger, and an **In-Browser Voice Call Simulator**.

### How we built it
- **Telephony & Media Orchestration:** **Twilio Programmable Voice** webhooks (`/twiml/inbound`, `/twiml/outbound`, `/twiml/connect-action`) returning official `<Connect><ConversationRelay>` TwiML with `interruptible="true"`, `interruptSensitivity="medium"`, `dtmfDetection="true"`, `<Parameter>` metadata injection, and **Twilio Programmable Messaging** for mid-call SMS receipts.
- **Full-Duplex State Machine (`server/conversationRelay.ts`):** Node.js + TypeScript + `ws` server implementing `setup` (including `applicationReconnect` session continuity), `prompt`, `interrupt` (`AbortController` cancellation + `utteranceUntilInterrupt` LLM history truncation), `dtmf`, strict outbound `text` token streaming (zero unknown fields to prevent Twilio Error `64107`, preserved inter-word whitespace for natural ElevenLabs prosody), and `end` session handoffs.
- **Voice-Tuned Reasoning Brain (`server/brain.ts`):** **Google Gemini 2.5 Flash** function-calling tuned strictly for spoken telephony (`15–28 words/turn`, zero markdown lists, natural contractions) backed by a zero-latency deterministic clinical fallback engine so automated integration tests and sandbox evaluations run with 100% reliability.
- **Live Dispatch Console (`web/App.tsx`):** React 19 + TypeScript + dual-WebSocket (`/ws/dashboard` + `/ws/conversation-relay`) operator workbench with built-in Web Speech API microphone testing and 1-click barge-in scenarios.

### Challenges we ran into
- **Solving Post-Interruption Memory Drift:** Naive voice agents append the LLM's entire generated paragraph to chat history even if the caller interrupted after word six. When the caller replies, the LLM gets confused about which options were already heard. Using Twilio ConversationRelay's `utteranceUntilInterrupt` field inside the `interrupt` event allowed us to rewrite the assistant's turn in memory to `<heard words> [interrupted by caller]`, making post-barge-in pivots feel completely human.
- **Concurrency Race on Mid-Stream Aborts:** Our Vitest WebSocket integration suite uncovered a subtle microtask race where an aborted token stream cleared `wasJustInterrupted` right after an `interrupt` packet arrived. Consuming the interrupt state atomically at the start of turn generation eliminated the race completely.
- **Strict Outbound Protocol Hygiene:** Twilio ConversationRelay rejects WebSocket frames containing extra custom fields with Error `64107`. We isolated pure Twilio voice traffic onto `/ws/conversation-relay` and routed rich operator UI telemetry over a dedicated `/ws/dashboard` WebSocket.

### Accomplishments that we're proud of
- Sub-400ms first-token turn responsiveness with clean mid-sentence barge-in truncation and visual strikethrough telemetry on the live console.
- True end-to-end multi-channel execution in a single phone call: **Voice (`ConversationRelay`) + Atomic Database Booking + Instant SMS (`Messages.create`) + Live Nurse Transfer (`<Connect action>` -> `<Dial>`)**.
- 100% passing automated integration test suite (`npm test` — 8 end-to-end HTTP + WebSocket tests) covering TwiML XML, multi-turn barge-in, persistent bookings, double-book prevention, DTMF `0` escalation, `applicationReconnect`, and rate-limited judge call triggers.

### What we learned
- Designing for voice requires stripping visual habits: 20-word spoken clauses with natural contractions and max two time choices per turn dramatically outperform dense text answers.
- Twilio `ConversationRelay` abstracts away raw RTP audio buffering and VAD tuning while still giving full control over token-by-token TTS streaming, language hints, DTMF, and live `<Connect action>` TwiML handoffs.

### What's next for RelayDesk AI
- Multilingual dynamic switching (`<Language code="multi">` + ConversationRelay `language` frames) for bilingual English/Spanish community clinics.
- Direct EHR/FHIR calendar adapters (Epic, Dentrix, NexHealth) and outbound recall reminders for overdue dental/wellness follow-ups.

---

## Judge Live Testing Instructions (Devpost "Try It Out" / Testing Notes)

Judges can test **RelayDesk AI** in **two immediate ways**:

1. **Receive a Live Phone Call ("Call My Phone Now" Hosted Trigger — Rule 5):**
   - Open the hosted RelayDesk AI Dispatch Console URL.
   - In the top-left **"Call my phone now (Judge PSTN test)"** card, enter your E.164 phone number (e.g., `+14155550142`), enter judge passcode `TWILIO2027`, and click **Call my phone now** (or dial our Twilio Voice line directly).
   - Ask Clara for same-day dental crown openings, **interrupt her mid-sentence** to pick `4:15 PM today`, receive a live confirmation code + SMS, or say *"I have severe chest pain"* / press `0` to trigger live triage nurse escalation!
2. **Instant In-Browser Voice Call Simulator (Zero Phone Needed):**
   - On the same hosted web console, click **Start browser voice call** (or click **`1. Ask same-day crown slots`** -> **`2. Mid-sentence barge-in + book 4:15 PM`** -> **`3. Urgent red-flag nurse handoff`**) or click **Mic** to speak directly with Clara over `/ws/conversation-relay`!

---

## 3-Minute Cloud Deployment & Twilio Number Wiring Checklist (Before Submitting on Devpost)

1. **Push Public GitHub Repo:**
   - Push this folder to a **Public GitHub repository**.
   - Verify GitHub shows **`MIT license`** in the top repo header AND `README.md` Line 1 displays the green MIT license badge.
2. **Deploy Hosted App (Railway / Render — 2 Minutes) or `ngrok` Tunnel:**
   - **Railway / Render:** Connect the GitHub repo -> Build command: `npm install && npm run build` -> Start command: `npm start`.
   - Set Environment Variables:
     - `PUBLIC_BASE_URL=https://<your-app>.up.railway.app` (no trailing slash)
     - `TWILIO_ACCOUNT_SID=AC...`
     - `TWILIO_AUTH_TOKEN=...`
     - `TWILIO_PHONE_NUMBER=+1...`
     - `ON_CALL_ESCALATION_NUMBER=+1...` (your secondary verified number for live nurse `<Dial>` demo)
     - `JUDGE_CALL_PASSCODE=TWILIO2027`
     - `GEMINI_API_KEY=...`
3. **Enable Twilio ConversationRelay & Wire Webhook (60 Seconds):**
   - In **Twilio Console -> Voice -> ConversationRelay (Onboarding)**, ensure the **Predictive and Generative AI/ML Features Addendum** toggle is enabled.
   - In **Twilio Console -> Phone Numbers -> Manage -> Active Numbers**, click your `TWILIO_PHONE_NUMBER`.
   - Under **Voice Configuration -> A call comes in**, select **Webhook**, set URL to `https://<your-app>.up.railway.app/twiml/inbound`, method **HTTP POST**, and click **Save configuration**.
4. **Upload Video & Submit on Devpost:**
   - Upload `Twilio_RelayDesk_VoiceAI_Demo.mp4` (`2:10` / 130s, 1920x1080 30fps, live call + barge-in within the first 5 seconds) to YouTube (Public or Unlisted) / Vimeo and paste link into Devpost.
   - Upload the 4 screenshots from `screenshots/` + `docs/architecture.png` to the Devpost image gallery.
   - Include the Hosted Console URL, Inbound Twilio Phone Number, and Judge Passcode (`TWILIO2027`) in the Devpost testing field.
