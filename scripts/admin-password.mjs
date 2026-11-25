import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

// Keep the password out of argv, environment variables, shell history and terminal echo.
if (!process.stdin.isTTY || !process.stdout.isTTY || process.argv.length !== 2) {
    console.error('Run npm run admin:password interactively. Do not pass a password as an argument.');
    process.exitCode = 1;
} else {
    const hiddenOutput = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const input = createInterface({ input: process.stdin, output: hiddenOutput, terminal: true });
    try {
        process.stdout.write('Admin password (at least 14 characters; input hidden): ');
        let password = await input.question('');
        process.stdout.write('\nRepeat password: ');
        let confirmation = await input.question('');
        process.stdout.write('\n');
        if ([...password].length < 14 || Buffer.byteLength(password, 'utf8') > 1024) throw new Error('Use at least 14 characters and at most 1024 UTF-8 bytes.');
        if (password !== confirmation) throw new Error('Passwords do not match.');
        const salt = randomBytes(16);
        const bytes = Buffer.from(password, 'utf8');
        password = '';
        confirmation = '';
        let derived;
        try {
            derived = pbkdf2Sync(bytes, salt, 600_000, 32, 'sha256');
            console.log(`pbkdf2-sha256:600000:${salt.toString('hex')}:${derived.toString('hex')}`);
        } finally {
            bytes.fill(0);
            derived?.fill(0);
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally { input.close(); }
}
