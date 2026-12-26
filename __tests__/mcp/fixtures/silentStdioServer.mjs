import fs from 'node:fs';

fs.appendFileSync(process.env.PID_FILE, `${process.pid}\n`);
setInterval(() => {}, 60_000);
