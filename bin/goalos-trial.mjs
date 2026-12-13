#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { startTrial,submitTrial,openTrial,checkTrial,observeTrial,trialFeedback,trialHistory } from '../src/trial.mjs';

const actions = {
  start:[startTrial,'store goal source','plan'],
  history:[trialHistory,'store input'],
  submit:[submitTrial,'store input source','parent'],
  open:[openTrial,'store id to'],
  check:[checkTrial,'store token session'],
  observe:[observeTrial,'store token session status proof','message'],
  feedback:[trialFeedback,'store id receipt'],
};
try {
  const [name,...args]=process.argv.slice(2);
  if (!Object.hasOwn(actions,name)) throw Error('Use start, submit, open, check, observe, history or feedback. See docs/trial.md.');
  const [fn,required,optional]=actions[name];
  const keys=required.split(' ');
  const options=Object.fromEntries([...keys,optional].filter(Boolean).map(k=>[k,{type:'string'}]));
  const {values}=parseArgs({args,options});
  for(const key of keys) if(!values[key]) throw Error('Missing --'+key);
  console.log(JSON.stringify(fn(values)));
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
