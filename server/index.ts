import { createRelayDeskServer } from './app.js';
import { resolveWsRelayUrl } from './config.js';

const instance = createRelayDeskServer();

instance
  .start()
  .then((port) => {
    const base =
      instance.config.publicBaseUrl.includes('localhost')
        ? `http://localhost:${port}`
        : instance.config.publicBaseUrl;
    console.log('');
    console.log('==================================================================');
    console.log(' RelayDesk AI — Twilio ConversationRelay Voice Dispatcher Online');
    console.log('==================================================================');
    console.log(` Dispatch Console : http://localhost:${port}`);
    console.log(` Inbound TwiML    : ${base}/twiml/inbound`);
    console.log(` Outbound TwiML   : ${base}/twiml/outbound`);
    console.log(` Connect Action   : ${base}/twiml/connect-action`);
    console.log(` Relay WebSocket  : ${resolveWsRelayUrl(base)}`);
    console.log('==================================================================');
    console.log('');
  })
  .catch((err) => {
    console.error('Failed to start RelayDesk AI server:', err);
    process.exit(1);
  });
