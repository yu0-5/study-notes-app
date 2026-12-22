import { evaluateKnowledge } from '../knowledge/cases.js';

const result = evaluateKnowledge();
console.log(JSON.stringify(result, null, 2));
if (result.hybrid.recallAtK < 0.85 || result.hybrid.mrrAtK < 0.8 || result.hybrid.emptyOnNegative < 1) {
  process.exitCode = 1;
}
