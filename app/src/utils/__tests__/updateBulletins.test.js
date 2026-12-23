import { describe, expect, it } from 'vitest'
import { groupBulletins, parseUpdateBulletins } from '../updateBulletins.js'
const notes = ['# 浪浪创意工作台 v2.1.194 更新内容','','## 当前功能','','当前摘要','','## 更近功能（v2.1.193）','','193摘要','','## 中间功能（v2.1.192）','','192摘要'].concat(Array.from({length:12},(_,i)=>[`## 历史${i}（v2.1.${191-i}）`,`历史摘要${i}`]).flat()).join('\n')
describe('update bulletins',()=>{
  it('parses versions from cumulative headings',()=>{const rows=parseUpdateBulletins(notes,'2.1.194');expect(rows[0]).toMatchObject({version:'2.1.194',title:'当前功能'});expect(rows[2].version).toBe('2.1.192')})
  it('shows only current-to-target in full and folds at most ten older bulletins',()=>{const g=groupBulletins(notes,{current:'2.1.191',latest:'2.1.194'});expect(g.relevant.map(r=>r.version)).toEqual(['2.1.194','2.1.193','2.1.192','2.1.191']);expect(g.recent).toHaveLength(10);expect(g.hiddenOlder).toBe(1);expect(g.recent[0].version).toBe('2.1.190')})
  it('keeps legacy plain notes readable',()=>{const g=groupBulletins('普通更新说明\n第二行',{current:'2.1.1',latest:'2.1.2'});expect(g.structured).toBe(false);expect(g.flat).toEqual(['普通更新说明','第二行'])})
})
