const { hashPassword, validPassword } = require('../src/accounts/credentials');
const { recoverAdministrator } = require('../src/accounts/store');
const { closeDatabase } = require('../src/database/sqlite');

async function main() {
  if (process.argv.length !== 3 || process.stdin.isTTY) {
    throw new Error('Usage: provide the new password via standard input to recover-admin.js USERNAME');
  }
  process.stdin.setEncoding('utf8');
  let password = '';
  for await (const chunk of process.stdin) {
    password += chunk;
    if (Buffer.byteLength(password) > 130) throw new Error('The password exceeds 128 bytes.');
  }
  password = password.replace(/\r?\n$/, '');
  if (!validPassword(password)) throw new Error('Use at least 12 characters and up to 128 bytes.');
  recoverAdministrator(process.argv[2], await hashPassword(password));
  console.log('Administrator password updated. Previous sessions were revoked.');
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(closeDatabase);
