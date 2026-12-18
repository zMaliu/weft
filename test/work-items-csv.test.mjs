import test from 'node:test';
import assert from 'node:assert/strict';
import {importWorkItemsCSV,exportWorkItemsCSV} from '../public/work-items-csv.js';
import {updateBoard} from '../src/v2/planning.mjs';

test('CSV 支持中文表头、多行验收标准、模块名和任务依赖',()=>{
  const modules=[{id:'M1',name:'项目检索'}];
  const csv='\uFEFF编号,标题,模块,类型,点数,状态,依赖编号,验收标准\r\n'+
    'T1,"准备索引, 移除旧字段",项目检索,任务,3,待办,,\"断言字段为空\n断言项目可查询\"\r\n'+
    'T2,修复搜索,项目检索,缺陷,2,进行中,T1,支持全角字符\r\n';
  const imported=importWorkItemsCSV(csv,modules);
  const doc={framework:{tasks:[],modules},team:{members:[]}};
  updateBoard(doc,{import:imported},{role:'owner',login:'owner'});
  assert.equal(doc.framework.tasks[0].title,'准备索引, 移除旧字段');
  assert.deepEqual(doc.framework.tasks[0].acceptance,['断言字段为空','断言项目可查询']);
  assert.equal(doc.framework.tasks[1].type,'Bug');
  assert.deepEqual(doc.framework.tasks[1].dependsOn,['T1']);
  assert.throws(()=>updateBoard(doc,{import:imported},{role:'owner',login:'owner'}),/冲突/);
  assert.throws(()=>updateBoard(doc,{import:imported},{role:'member',login:'member'}),{status:403});
});

test('CSV 导出保护公式前缀并支持再次导入',()=>{
  const value='=SUM(A1)';
  const csv=exportWorkItemsCSV([{id:'T1',title:value,module:'M1',note:'写入 "引用" 文本',acceptance:['甲','乙']}]);
  assert.ok(csv.includes('"\''+value+'"'));
  assert.deepEqual(importWorkItemsCSV(csv).workItems,[{id:'T1',title:value,module:'M1',note:'写入 "引用" 文本',acceptance:['甲','乙']}]);
  assert.throws(()=>importWorkItemsCSV('title\n"open'),/未闭合/);
  assert.throws(()=>importWorkItemsCSV('title,module\n缺了一列'),/列数/);
  assert.throws(()=>importWorkItemsCSV('title,标题\n重复,重复'),/重复/);
});
