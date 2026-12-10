const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const SPECIALS = '!@#$';

function generateTemporaryPassword(length = 14) {
  const chars = [];
  for (let i = 0; i < length - 2; i += 1) {
    chars.push(ALPHABET[crypto.randomInt(ALPHABET.length)]);
  }
  chars.push(SPECIALS[crypto.randomInt(SPECIALS.length)]);
  chars.push(String(crypto.randomInt(10)));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

module.exports = { generateTemporaryPassword };
