# RelayDesk AI — System Architecture (`Twilio ConversationRelay`)

![RelayDesk AI System Architecture](./docs/architecture.png)

## 1. Architectural Overview

**RelayDesk AI** is a real-time, full-duplex clinic and service Voice AI dispatcher built natively on **Twilio `<Connect><ConversationRelay>`**, **Twilio Programmable Voice (`Calls.create`)**, and **Twilio Programmable Messaging (`Messages.create`)**, powered by **Google Gemini 2.5 Flash** tool-calling with a deterministic clinical fallback engine.

Unlike legacy `<Gather>` voice bots that wait for silence timers, buffer entire paragraphs, and lose conversational state when a caller interrupts, RelayDesk AI operates as an **event-driven bidirectional WebSocket state machine**:

1. **Telephony Media & Turn Orchestration (`Twilio ConversationRelay`)**: Twilio handles PSTN media termination, **Deepgram `nova-3-general`** low-latency speech-to-text, **ElevenLabs (`UgBBYS2sOqTuMpoF3BR0`)** neural text-to-speech, and sub-second caller barge-in detection (`interruptible="true"`, `interruptSensitivity="medium"`, `dtmfDetection="true"`).
2. **Context-Aware Barge-In Truncation (`WSS /ws/conversation-relay`)**: When a caller speaks over the agent, Twilio sends an `interrupt` JSON frame carrying `utteranceUntilInterrupt` and `durationUntilInterruptMs`. RelayDesk immediately triggers an `AbortController` to stop outbound token streaming in `<5ms` **and truncates the assistant's turn in LLM memory to the exact words the caller actually heard**, preventing stale context hallucinations.
3. **Mid-Call Action Execution (<20ms Local + Live Twilio SMS & Nurse `<Dial>`)**: While the caller is still on the line, RelayDesk executes 4 real backend tools — looking up patient CRM history, checking live open slots with atomic double-book protection, dispatching an instant **Twilio SMS confirmation code (`RD-xxxx`)**, or emitting ConversationRelay's `{"type":"end","handoffData":"..."}` message to seamlessly `<Dial>` the on-call triage nurse via `POST /twiml/connect-action`.

---

## 2. End-to-End Call Lifecycle & Sequence

```
PSTN Caller / Judge               Twilio Voice + ConversationRelay              RelayDesk AI (Node.js + TS + WS)
        |                                        |                                             |
        |--- 1. Inbound Call or /api/call-judge ->|                                             |
        |                                        |--- 2. POST /twiml/inbound (or /outbound) -->|
        |                                        |<-- 3. <Connect action="/twiml/connect-action"><ConversationRelay url="wss://.../ws/conversation-relay" />
        |                                        |                                             |
        |<== 4. Plays welcomeGreeting ===========|=== 5. WSS Upgrade + {"type":"setup"} ======>|
        |                                        |                                             |
        |--- 6. "Any crown openings today?" ---->|--- 7. {"type":"prompt","last":true} ------->|
        |                                        |                                             |-- Tool: lookupCallerHistory()
        |                                        |                                             |-- Tool: findOpenAppointmentSlots()
        |<== 8. Streams ElevenLabs TTS ==========|<== 9. {"type":"text","token":"...","last":false..true}
        |                                        |                                             |
        |--- 10. BARGE-IN: "Skip 2:30, take 4:15"|--- 11. {"type":"interrupt",                 |
        |        (Cuts off TTS playback!)        |         "utteranceUntilInterrupt":"..."} -->|--> AbortController.abort()
        |                                        |                                             |--> Truncates LLM memory to heard words
        |                                        |--- 12. {"type":"prompt","last":true} ------>|
        |                                        |                                             |-- Tool: confirmBookingAndSendSms()
        |<-- 13. Instant SMS: Code RD-4821 ------|<-- 14. Twilio Messages.create() ------------|
        |<== 15. "Got it, confirmed 4:15 PM..." =|<== 16. {"type":"text","last":true} =========|
        |                                        |                                             |
        |--- 17. Red-Flag Symptom / DTMF "0" --->|--- 18. {"type":"prompt"} or {"type":"dtmf"} |
        |                                        |                                             |-- Tool: routeUrgentEscalation()
        |                                        |<== 19. {"type":"end","handoffData":"..."} ==|
        |                                        |--- 20. POST /twiml/connect-action --------->|
        |<== 21. Live Bridge to Triage Nurse ====|<-- 22. <Response><Say/><Dial>+1844...</Dial>|
```

---

## 3. Production Protocol Compliance Details

| Requirement | RelayDesk AI Implementation |
| :--- | :--- |
| **Strict Outbound WS Schema** | Sends only official Twilio `ConversationRelay` properties (`type`, `token`, `last`, `interruptible`, `preemptible`, `lang`, or `type: "end", handoffData`). Zero extra fields, eliminating Twilio Error `64107`. |
| **Token Spacing Preservation** | Token chunker preserves trailing inter-word whitespace as mandated by Twilio's `<ConversationRelay>` token streaming guidelines so ElevenLabs prosody never merges words. |
| **Webhook & WS Security** | Optional `X-Twilio-Signature` cryptographic verification (`twilio.validateRequest`) on both HTTP TwiML webhooks and WebSocket HTTP `Upgrade` handshakes (`TWILIO_VALIDATE_SIGNATURE=true`). |
| **Judge Outbound Safeguards** | `POST /api/call-judge` enforces E.164 normalization, passcode verification (`JUDGE_CALL_PASSCODE`), and sliding-window IP rate limiting (`JUDGE_CALL_RATE_LIMIT_PER_HOUR`). |
| **Dual WebSocket Isolation** | `/ws/conversation-relay` serves pure Twilio voice sessions while `/ws/dashboard` streams rich UI telemetry, tool receipts, and strikethrough barge-in diffs to the React 19 operator console. |
