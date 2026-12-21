import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createRelayDeskServer, RelayDeskServerInstance } from '../server/app.js';

const ALLOWED_TWILIO_TEXT_KEYS = new Set([
  'type',
  'token',
  'last',
  'interruptible',
  'preemptible',
  'lang',
]);

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

describe('RelayDesk AI — Twilio ConversationRelay Integration Suite', () => {
  let instance: RelayDeskServerInstance;
  let port: number;
  let tempStoreFile: string;

  beforeEach(async () => {
    tempStoreFile = path.join(
      os.tmpdir(),
      `relaydesk-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`
    );
    instance = createRelayDeskServer({
      port: 0,
      publicBaseUrl: 'https://relaydesk-demo.up.railway.app',
      twilioPhoneNumber: '+18445550199',
      onCallEscalationNumber: '+18445550111',
      judgeCallPasscode: 'TWILIO2027',
      judgeCallRateLimitPerHour: 2,
      geminiApiKey: '', // Force deterministic clinical brain in automated CI tests
      storeFilePath: tempStoreFile,
      tokenStreamDelayMs: 30,
    });
    port = await instance.start(0);
  });

  afterEach(async () => {
    await instance.stop();
    try {
      if (fs.existsSync(tempStoreFile)) fs.unlinkSync(tempStoreFile);
    } catch {
      // ignore cleanup errors
    }
  });

  it('returns spec-compliant <Connect><ConversationRelay /></Connect> TwiML for inbound & outbound calls', async () => {
    const inboundRes = await fetch(`http://localhost:${port}/twiml/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: '+14155550142', To: '+18445550199' }),
    });

    expect(inboundRes.status).toBe(200);
    expect(inboundRes.headers.get('content-type')).toContain('text/xml');
    const inboundXml = await inboundRes.text();

    expect(inboundXml).toContain('<Response>');
    expect(inboundXml).toContain(
      '<Connect action="https://relaydesk-demo.up.railway.app/twiml/connect-action">'
    );
    expect(inboundXml).toContain(
      '<ConversationRelay url="wss://relaydesk-demo.up.railway.app/ws/conversation-relay"'
    );
    expect(inboundXml).toContain('ttsProvider="ElevenLabs"');
    expect(inboundXml).toContain('voice="UgBBYS2sOqTuMpoF3BR0"');
    expect(inboundXml).toContain('transcriptionProvider="Deepgram"');
    expect(inboundXml).toContain('speechModel="nova-3-general"');
    expect(inboundXml).toContain('interruptible="true"');
    expect(inboundXml).toContain('<Parameter name="dispatchDirection" value="inbound"/>');
    expect(inboundXml).toContain('<Parameter name="callerPhone" value="+14155550142"/>');

    const outboundRes = await fetch(
      `http://localhost:${port}/twiml/outbound?to=${encodeURIComponent('+13125550188')}`,
      { method: 'POST' }
    );
    expect(outboundRes.status).toBe(200);
    const outboundXml = await outboundRes.text();
    expect(outboundXml).toContain('<Parameter name="dispatchDirection" value="outbound"/>');
    expect(outboundXml).toContain('<Parameter name="callerPhone" value="+13125550188"/>');
  });

  it('bridges urgent escalations to <Dial> on POST /twiml/connect-action when HandoffData is present', async () => {
    const handoffPayload = JSON.stringify({
      reasonCode: 'urgent-escalation',
      escalationId: 'ESC-9012',
      targetDepartment: 'On-Call Triage Nurse Desk',
      handoffNumber: '+18445550111',
    });

    const res = await fetch(`http://localhost:${port}/twiml/connect-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        CallSid: 'CA1111222233334444',
        SessionStatus: 'ended',
        HandoffData: handoffPayload,
      }),
    });

    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('<Say>');
    expect(xml).toContain('<Dial>+18445550111</Dial>');
  });

  it('executes full setup -> prompt -> tool-call -> mid-stream interrupt -> booking & disk persistence over WebSocket', async () => {
    const relayWs = await openWs(`ws://localhost:${port}/ws/conversation-relay`);
    const dashWs = await openWs(`ws://localhost:${port}/ws/dashboard`);

    const dashEvents: Array<Record<string, unknown>> = [];
    dashWs.on('message', (raw) => {
      dashEvents.push(JSON.parse(raw.toString()));
    });

    const collectTurnReply = (ws: WebSocket): Promise<{
      packets: Array<Record<string, unknown>>;
      combinedText: string;
    }> =>
      new Promise((resolve) => {
        const packets: Array<Record<string, unknown>> = [];
        let combinedText = '';
        const onMsg = (raw: Buffer) => {
          const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
          packets.push(parsed);
          if (parsed.type === 'text') {
            // Ensure zero unknown fields so Twilio Error 64107 never occurs
            for (const key of Object.keys(parsed)) {
              expect(ALLOWED_TWILIO_TEXT_KEYS.has(key)).toBe(true);
            }
            combinedText += String(parsed.token || '');
            if (parsed.last === true) {
              ws.off('message', onMsg);
              resolve({ packets, combinedText });
            }
          }
        };
        ws.on('message', onMsg);
      });

    // 1. Send Twilio setup message
    relayWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX9876543210abcdef9876543210abcdef',
        callSid: 'CA1234567890abcdef1234567890abcdef',
        from: '+14155550142',
        to: '+18445550199',
        direction: 'inbound',
        customParameters: { dispatchDirection: 'inbound' },
      })
    );

    // 2. Turn 1: Caller asks for same-day dental slots -> triggers lookupCallerHistory + findOpenAppointmentSlots
    const turn1Promise = collectTurnReply(relayWs);
    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Hi, my temporary crown is hurting. Do you have any dental openings today?',
        lang: 'en-US',
        last: true,
      })
    );

    const turn1 = await turn1Promise;
    expect(turn1.packets.length).toBeGreaterThan(2);
    expect(turn1.combinedText).toContain('Jordan');
    expect(turn1.combinedText).toContain('Today at 2:30 PM');
    expect(turn1.combinedText).toContain('Today at 4:15 PM');

    // 3. Turn 2: Simulate mid-sentence caller barge-in (`interrupt`) while agent is streaming!
    const interruptedTokens: string[] = [];
    const interruptHandledPromise = new Promise<void>((resolve) => {
      dashWs.on('message', (raw) => {
        const evt = JSON.parse(raw.toString()) as { type?: string };
        if (evt.type === 'barge_in') {
          resolve();
        }
      });
    });

    const onMidStreamToken = (raw: Buffer) => {
      const parsed = JSON.parse(raw.toString()) as { type: string; token?: string };
      if (parsed.type === 'text') {
        interruptedTokens.push(parsed.token || '');
        if (interruptedTokens.length === 2) {
          relayWs.off('message', onMidStreamToken);
          // Caller barges in after 2 tokens!
          relayWs.send(
            JSON.stringify({
              type: 'interrupt',
              utteranceUntilInterrupt: interruptedTokens.join('').trim(),
              durationUntilInterruptMs: 540,
            })
          );
        }
      }
    };
    relayWs.on('message', onMidStreamToken);

    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'What openings do you have tomorrow morning?',
        lang: 'en-US',
        last: true,
      })
    );

    await interruptHandledPromise;

    // 4. Turn 3: Post-interrupt prompt — caller pivots immediately to Today at 4:15 PM!
    const turn3Promise = collectTurnReply(relayWs);
    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'Actually sorry to interrupt, lock in Today at 4:15 PM instead!',
        lang: 'en-US',
        last: true,
      })
    );

    const turn3 = await turn3Promise;
    expect(turn3.combinedText).toContain('Got it, pivoting right away.');
    expect(turn3.combinedText).toContain('Today at 4:15 PM');
    expect(turn3.combinedText).toMatch(/RD-\d{4}/);

    // 5. Verify persistent disk storage of booking, slot lock, tool receipts, and SMS outbox!
    const persistedRaw = fs.readFileSync(tempStoreFile, 'utf-8');
    const persisted = JSON.parse(persistedRaw);

    const slot102 = persisted.slots.find((s: { slotId: string }) => s.slotId === 'SLOT-102');
    expect(slot102.status).toBe('BOOKED');
    expect(slot102.bookedBy).toBe('Jordan Alvarez');
    expect(persisted.bookings[0].slotId).toBe('SLOT-102');
    expect(persisted.smsOutbox[0].to).toBe('+14155550142');
    expect(persisted.smsOutbox[0].body).toContain(persisted.bookings[0].confirmationCode);
    expect(persisted.metrics.totalInterruptsHandled).toBeGreaterThanOrEqual(1);

    const toolNamesExecuted = persisted.toolReceipts.map(
      (r: { toolName: string }) => r.toolName
    );
    expect(toolNamesExecuted).toContain('lookupCallerHistory');
    expect(toolNamesExecuted).toContain('findOpenAppointmentSlots');
    expect(toolNamesExecuted).toContain('confirmBookingAndSendSms');

    relayWs.close();
    dashWs.close();
  });

  it('executes routeUrgentEscalation and emits ConversationRelay {"type":"end","handoffData":...} on red-flag symptoms', async () => {
    const relayWs = await openWs(`ws://localhost:${port}/ws/conversation-relay`);

    relayWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX_URGENT_01',
        callSid: 'CA_URGENT_01',
        from: '+13125550188',
        to: '+18445550199',
      })
    );

    const endPacketPromise = new Promise<{
      spokenText: string;
      endPacket: { type: string; handoffData: string };
    }>((resolve) => {
      let spokenText = '';
      relayWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'text') {
          spokenText += msg.token || '';
        } else if (msg.type === 'end') {
          resolve({ spokenText, endPacket: msg });
        }
      });
    });

    relayWs.send(
      JSON.stringify({
        type: 'prompt',
        voicePrompt: 'I am having severe chest pain and shortness of breath right now.',
        lang: 'en-US',
        last: true,
      })
    );

    const { spokenText, endPacket } = await endPacketPromise;
    expect(spokenText).toContain('on-call triage nurse');
    expect(endPacket.type).toBe('end');

    const handoff = JSON.parse(endPacket.handoffData);
    expect(handoff.reasonCode).toBe('urgent-escalation');
    expect(handoff.severity).toBe('CRITICAL');
    expect(handoff.handoffNumber).toBe('+18445550111');

    relayWs.close();
  });

  it('protects POST /api/call-judge with E.164 validation, passcode check, and IP rate-limiting', async () => {
    // 1. Invalid phone number -> 400
    const badPhoneRes = await fetch(`http://localhost:${port}/api/call-judge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: 'not-a-phone', passcode: 'TWILIO2027' }),
    });
    expect(badPhoneRes.status).toBe(400);

    // 2. Wrong passcode -> 403
    const badPassRes = await fetch(`http://localhost:${port}/api/call-judge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '+14155550142', passcode: 'WRONG' }),
    });
    expect(badPassRes.status).toBe(403);

    // 3. Valid trigger #1 -> 200
    const ok1 = await fetch(`http://localhost:${port}/api/call-judge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '+14155550142', passcode: 'TWILIO2027' }),
    });
    expect(ok1.status).toBe(200);
    const ok1Json = await ok1.json();
    expect(ok1Json.ok).toBe(true);
    expect(ok1Json.to).toBe('+14155550142');

    // 4. Valid trigger #2 -> 200
    const ok2 = await fetch(`http://localhost:${port}/api/call-judge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '312-555-0188', passcode: 'TWILIO2027' }),
    });
    expect(ok2.status).toBe(200);

    // 5. Trigger #3 exceeds rate limit (2/hr in test config) -> 429
    const rateLimited = await fetch(`http://localhost:${port}/api/call-judge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '+14155550142', passcode: 'TWILIO2027' }),
    });
    expect(rateLimited.status).toBe(429);
  });

  it('prevents double-booking when a second caller attempts to claim an already-booked slot', async () => {
    const res1 = instance.store.bookSlot({
      slotId: 'SLOT-101',
      callerPhone: '+14155550142',
      callerName: 'Jordan Alvarez',
      reason: 'Crown check',
      smsSid: 'SM_FIRST',
      smsStatus: 'simulated-sandbox',
      fromNumber: '+18445550199',
      smsBody: 'Confirmed {{CODE}}',
    });
    expect(res1.ok).toBe(true);

    const res2 = instance.store.bookSlot({
      slotId: 'SLOT-101',
      callerPhone: '+13125550188',
      callerName: 'Priya Ramanathan',
      reason: 'Toothache',
      smsSid: 'SM_SECOND',
      smsStatus: 'simulated-sandbox',
      fromNumber: '+18445550199',
      smsBody: 'Confirmed {{CODE}}',
    });
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.error).toContain('already booked');
    }
  });

  it('triggers urgent nurse escalation when caller presses DTMF digit 0', async () => {
    const relayWs = await openWs(`ws://localhost:${port}/ws/conversation-relay`);

    relayWs.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX_DTMF_0',
        callSid: 'CA_DTMF_0',
        from: '+16465550193',
        to: '+18445550199',
      })
    );

    const endPromise = new Promise<{ type: string; handoffData: string }>((resolve) => {
      relayWs.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'end') resolve(msg);
      });
    });

    relayWs.send(JSON.stringify({ type: 'dtmf', digit: '0' }));
    const endMsg = await endPromise;
    expect(endMsg.type).toBe('end');
    expect(JSON.parse(endMsg.handoffData).reasonCode).toBe('urgent-escalation');
    relayWs.close();
  });

  it('preserves call session memory across ConversationRelay applicationReconnect', async () => {
    const beforeCalls = instance.store.getSnapshot().metrics.totalCallsHandled;
    const ws1 = await openWs(`ws://localhost:${port}/ws/conversation-relay`);
    ws1.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX_RECONN_1',
        callSid: 'CA_RECONN_SAME',
        from: '+14155550142',
        to: '+18445550199',
        connectionType: 'initial',
      })
    );
    await new Promise((r) => setTimeout(r, 40));
    ws1.close();

    const ws2 = await openWs(`ws://localhost:${port}/ws/conversation-relay`);
    ws2.send(
      JSON.stringify({
        type: 'setup',
        sessionId: 'VX_RECONN_1',
        callSid: 'CA_RECONN_SAME',
        from: '+14155550142',
        to: '+18445550199',
        connectionType: 'reconnect',
        reconnectAttempt: 1,
      })
    );
    await new Promise((r) => setTimeout(r, 40));
    const afterCalls = instance.store.getSnapshot().metrics.totalCallsHandled;
    expect(afterCalls).toBe(beforeCalls + 1);
    ws2.close();
  });
});
