import fs from "node:fs";
const w=(o)=>fs.appendFileSync(process.env.SR_BODIES,JSON.stringify(o)+"\n");
export default class {
  onHookStart(h){w({hs:h.name,e:h.entity?.name})} onHookEnd(h){w({he:h.name,e:h.entity?.name})}
  onTestCaseResult(t){w({res:t.name,state:t.result()?.state,hooks:t.task?.result?.hooks})}
  onTaskUpdate(p){for(const x of p)if(x[1]?.hooks&&x[1].state==="fail")w({upd:x[1].state,hooks:x[1].hooks})}
}
