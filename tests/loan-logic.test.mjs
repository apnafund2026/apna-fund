import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const html = fs.readFileSync("index.html", "utf8");
function extractFunction(name) {
  const start = html.indexOf("function " + name + "(");
  assert.notEqual(start, -1, name + " exists");
  const open = html.indexOf("{", start);
  let depth = 0, quote = null, escaped = false;
  for (let i = open; i < html.length; i++) {
    const c = html[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (c === "\\\\") escaped = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; continue; }
    if (c === "{") depth++;
    if (c === "}" && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error("Unclosed function " + name);
}
const sandbox = {
  db: { loans: [], externalLoans: [], savings: [], members: [] },
  dateNow: () => "2026-12-08",
  addCalendarMonths(date, months) {
    const d = new Date(date); const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + months);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth()+1, 0).getDate()));
    return d;
  },
  externalLoanCalc: x => ({ principal: Number(x.amount || 0) - Number(x.principalPaid || 0) }),
  verifiedPrincipalFund: () => sandbox.db.savings.filter(x => x.status === "Verified").reduce((a,x)=>a+Number(x.amount||0),0),
  money: n => String(n),
  toast: () => {},
  loanMember: { value: "M1" }, loanAmount: { value: "1" }, loanDate: { value: "2026-12-08" },
  loanDue: { value: "2027-01-08" }, loanType: { value: "Member Loan" },
  save: () => {}, window: {}
};
vm.createContext(sandbox);
for (const name of ["principalOutstanding","pendingLoanReserve","loanCapStatus","loanCalc"]) {
  vm.runInContext(extractFunction(name), sandbox);
}
test("Not Approved and Pending Approval loans do not accrue debt or interest", () => {
  for (const status of ["Pending Approval","Not Approved"]) {
    const c = sandbox.loanCalc({status, amount:700, date:"2026-01-01"}, "2026-12-08");
    assert.equal(c.principal,0); assert.equal(c.interest,0); assert.equal(c.total,0);
  }
});
test("Approved loan accrues 2% for first six months and 3% from month seven", () => {
  const c = sandbox.loanCalc({status:"Approved", amount:1000, date:"2026-01-01"}, "2026-08-01");
  assert.ok(Math.abs(c.interest - (1000*0.02*181/30 + 1000*0.03*31/30)) < 0.001, "daily simple interest: six calendar months at 2%, then 3%");
  assert.equal(c.principal,1000);
});
test("70% cap reserves pending applications and counts approved principal once", () => {
  sandbox.db.savings=[{amount:1000,status:"Verified"}];
  sandbox.db.loans=[
    {id:"A",amount:300,status:"Approved",principalPaid:100},
    {id:"B",amount:200,status:"Pending Approval"},
    {id:"C",amount:900,status:"Not Approved"}
  ];
  const c=sandbox.loanCapStatus();
  assert.equal(c.cap,700);
  assert.equal(c.used,400);
  assert.equal(c.available,300);
});
test("rejected and pending loans are excluded from issued principal", () => {
  sandbox.db.loans=[
    {amount:700,status:"Not Approved"},
    {amount:100,status:"Pending Approval"},
    {amount:250,status:"Approved",principalPaid:50}
  ];
  assert.equal(sandbox.principalOutstanding(),200);
  assert.equal(sandbox.pendingLoanReserve(),100);
});
