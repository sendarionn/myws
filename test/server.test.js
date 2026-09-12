'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { extractLinks, serializePage, parsePage, buildGraph, pageRank, sortPages, buildRelations } = require('../server')

const pages = [
  { id: 'a', title: 'A', body: '[B]\n[C]', created_at: '2026-01-01', updated_at: '2026-01-01' },
  { id: 'b', title: 'B', body: '[D]', created_at: '2026-01-01', updated_at: '2026-01-02' },
  { id: 'c', title: 'C', body: '', created_at: '2026-01-01', updated_at: '2026-01-03' },
  { id: 'd', title: 'D', body: '', created_at: '2026-01-01', updated_at: '2026-01-04' }
]

test('タイトルと本文で使えるブラケットリンクを抽出する', () => {
  assert.deepEqual(extractLinks('[A] x [B] [A]\n[ ] [[C]]'), ['A', 'B'])
  assert.deepEqual(extractLinks('[myim]の辞書共有\n本文'), ['myim'])
})

test('ページを本文の空白を保って往復変換する', () => {
  const page = { id: 'abc', title: '[辞書] 共有', body: ' 行\n\t子', created_at: '2026-01-01', updated_at: '2026-01-02' }
  const source = serializePage(page)
  assert.deepEqual(parsePage(source), page)
  assert.match(source, /\n\n\[辞書\] 共有\n 行\n\t子$/)
})

test('旧形式のページも読み込める', () => {
  const source = '@id\tabc\n@title\t"旧ページ"\n@created_at\t2026-01-01\n@updated_at\t2026-01-02\n\n本文'
  assert.equal(parsePage(source).title, '旧ページ')
})

test('リンク探索は無向、PageRankは有向で扱う', () => {
  const graph = buildGraph(pages)
  assert.deepEqual([...graph.neighbors.get('b')].sort(), ['a', 'd'])
  assert.deepEqual([...graph.outgoing.get('b')], ['d'])
  const ranks = pageRank(pages, graph.outgoing)
  assert.ok(ranks.get('d') > ranks.get('a'))
  assert.equal(sortPages(pages, 'pagerank', ranks)[0].id, 'd')
})

test('2-hop linksを経由ページごとにまとめる', () => {
  const graph = buildGraph(pages)
  const state = { pages, ...graph, ranks: pageRank(pages, graph.outgoing) }
  const value = buildRelations(state, 'a', 'title')
  assert.deepEqual(value.links.map(page => page.id), ['b', 'c'])
  assert.deepEqual(value.twoHopGroups.map(group => ({ via: group.via.id, pages: group.pages.map(page => page.id) })), [
    { via: 'b', pages: ['d'] }
  ])
})

test('本文が空のリンク先にもリンク元と2-hopを生成する', () => {
  const graph = buildGraph(pages)
  const state = { pages, ...graph, ranks: pageRank(pages, graph.outgoing) }
  const value = buildRelations(state, 'c', 'title')
  assert.deepEqual(value.links.map(page => page.id), ['a'])
  assert.deepEqual(value.twoHopGroups.map(group => ({ via: group.via.id, pages: group.pages.map(page => page.id) })), [
    { via: 'a', pages: ['b'] }
  ])
})
