// Sends plain-text emails through Resend's HTTPS API (https://resend.com/docs/api-reference/emails/send-email).
// No SDK: one fetch per email.

/** A send({ to, subject, text }) function, or null when RESEND_API_KEY / EMAIL_FROM aren't set. */
export function makeMailer(config) {
  if (!config.resendApiKey || !config.emailFrom) return null;
  return async function send({ to, subject, text }) {
    const res = await fetch(config.resendApiUrl + '/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.resendApiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.emailFrom, to: [].concat(to), subject, text }),
      signal: AbortSignal.timeout(15_000)
    });
    if (!res.ok) throw new Error(`Resend refused the email (${res.status}): ${(await res.text()).slice(0, 300)}`);
  };
}
