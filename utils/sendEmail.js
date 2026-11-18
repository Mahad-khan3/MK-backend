const https = require('https');

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    }).on('error', reject);
  });
}

const sendEmail = async (options) => {
  const webhookUrl = process.env.EMAIL_WEBHOOK_URL;

  if (!webhookUrl || webhookUrl === 'YOUR_WEBHOOK_URL') {
    console.log(`\n========================================`);
    console.log(`[OTP] Email: ${options.email}`);
    console.log(`========================================\n`);
    return;
  }

  try {
    const params = new URLSearchParams({
      to: options.email,
      subject: options.subject,
      html: options.message,
    });

    let fullUrl = `${webhookUrl}?${params.toString()}`;
    let result = await httpsGet(fullUrl);

    if (result.status === 301 || result.status === 302) {
      const redirectUrl = result.headers.location;
      if (redirectUrl) {
        result = await httpsGet(redirectUrl);
      }
    }

    console.log(`[EMAIL SENT] To: ${options.email} | Status: ${result.status}`);
    return result.body;
  } catch (err) {
    console.error('[EMAIL ERROR]', err.message);
    return null;
  }
};

module.exports = sendEmail;
