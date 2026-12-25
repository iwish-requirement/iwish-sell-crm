import assert from "node:assert/strict"
import test from "node:test"
import { plainBonusTerms } from "../../lib/services/bonus-terms-plain.ts"

test("表格收成一行一个表格行，空单元格留空", () => {
  const html = `
    <table>
      <tr><td>年度目标（美元）</td><td>销售额目标完成比例</td></tr>
      <tr><td>整站销售额目标910万</td><td>低于60%</td></tr>
      <tr><td>&nbsp;</td><td>60%≤完成比例＜80%</td></tr>
    </table>`
  assert.equal(plainBonusTerms(html), [
    "年度目标（美元）\t销售额目标完成比例",
    "整站销售额目标910万\t低于60%",
    "\t60%≤完成比例＜80%",
  ].join("\n"))
})

test("单元格里的两段文字收成一格，不再拆成空行", () => {
  const html = "<table><tr><td><p>销售额目标对应</p><p>服务执行日期</p></td><td>激励奖金（美元）</td></tr><tr><td>2026/10/23-2026/12/31</td><td>11000</td></tr></table>"
  assert.equal(plainBonusTerms(html), "销售额目标对应 服务执行日期\t激励奖金（美元）\n2026/10/23-2026/12/31\t11000")
})

test("表格前后的说明单独成段", () => {
  const html = "<p>见下表</p><table><tr><th>目标</th><th>奖金</th></tr><tr><td>100万</td><td>1%</td></tr></table>"
  assert.equal(plainBonusTerms(html), "见下表\n目标\t奖金\n100万\t1%")
})

test("没有表格时保留换行", () => {
  assert.equal(plainBonusTerms("<p>美国站：8000000 roi&gt;6</p><p>欧洲站：2700000 roi&gt;7</p>"), "美国站：8000000 roi>6\n欧洲站：2700000 roi>7")
})
