import { env } from '../config/env.js';

// Posts server errors to a chat webhook (a Discord channel, Slack, Teams…) so someone hears about
// them. At most one message a minute; errors in between are counted into the next one.
// Only the route and error message are sent, never request bodies or who made the request.
const GAP = 60_000;
let last = -Infinity;
let held = 0;

export function alert(text) {
  if (!env.ALERT_WEBHOOK_URL) return;
  const now = Date.now();
  if (now - last < GAP) return void held++;
  last = now;
  const message = `${text}${held ? ` (and ${held} more since the last alert)` : ''}`.slice(0, 1900);
  held = 0;
  // content: Discord; text: Slack and most others. Each ignores the other's field.
  fetch(env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: message, text: message }) })
    .catch((err) => console.error('Could not send the error alert:', err.message));
}
