import { launch } from './launch.mjs';

launch(['connect', ...process.argv.slice(2)]).then(code => { process.exitCode = code; }).catch(error => {
  console.error('GlowOS · ' + error.message);
  process.exitCode = 1;
});
