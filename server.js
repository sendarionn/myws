'use strict'

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const ROOT = __dirname
const PUBLIC_DIR = path.join(ROOT, 'public')
const DATA_DIR = process.env.MYWS_DATA_DIR || path.join(ROOT, 'data', 'pages')
const PORT = Number(process.env.PORT || 3000)

function extractLinks(text) {
  const links = []
  const seen = new Set()
  for (const match of text.matchAll(/(?<!\[)\[([^\[\]\r\n]+)\](?!\])/gu)) {
    const title = match[1].trim()
    if (title && !seen.has(title)) {
      seen.add(title)
      links.push(title)
    }
  }
  return links
}

function serializePage(page) {
  return [
    `@id\t${page.id}`,
    `@created_at\t${page.created_at}`,
    `@updated_at\t${page.updated_at}`,
    '',
    page.title,
    page.body
  ].join('\n')
}

function parsePage(source) {
  const lines = source.split('\n')
  if (!lines[0]?.startsWith('@id\t')) {
    throw new Error('ページファイルの形式が不正')
  }
  if (lines[1]?.startsWith('@title\t')) {
    return {
      id: lines[0].slice(4),
      title: JSON.parse(lines[1].slice(7)),
      created_at: lines[2].slice('@created_at\t'.length),
      updated_at: lines[3].slice('@updated_at\t'.length),
      body: lines.slice(5).join('\n')
    }
  }
  if (!lines[1]?.startsWith('@created_at\t') || !lines[2]?.startsWith('@updated_at\t')) {
    throw new Error('ページファイルの形式が不正')
  }
  return {
    id: lines[0].slice(4),
    title: lines[4] || '',
    created_at: lines[1].slice('@created_at\t'.length),
    updated_at: lines[2].slice('@updated_at\t'.length),
    body: lines.slice(5).join('\n')
  }
}

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
}

function pageFileName(title) {
  if (!title || /[\/\0]/u.test(title) || title === '.' || title === '..') throw new Error('タイトルにファイル名として使えない文字があります')
  return `${title}.txt`
}

function findPageFile(id) {
  ensureDataDir()
  return fs.readdirSync(DATA_DIR).find(name => {
    if (!name.endsWith('.txt')) return false
    const firstLine = fs.readFileSync(path.join(DATA_DIR, name), 'utf8').split('\n', 1)[0]
    return firstLine === `@id\t${id}`
  })
}

function loadPages() {
  ensureDataDir()
  return fs.readdirSync(DATA_DIR)
    .filter(name => name.endsWith('.txt'))
    .map(name => {
      const source = fs.readFileSync(path.join(DATA_DIR, name), 'utf8')
      const page = parsePage(source)
      if (name !== pageFileName(page.title) || source.split('\n')[1]?.startsWith('@title\t')) savePage(page)
      return page
    })
}

function savePage(page) {
  ensureDataDir()
  const targetName = pageFileName(page.title)
  const currentName = findPageFile(page.id)
  fs.writeFileSync(path.join(DATA_DIR, targetName), serializePage(page), 'utf8')
  if (currentName && currentName !== targetName) fs.unlinkSync(path.join(DATA_DIR, currentName))
}

function buildGraph(pages) {
  const byTitle = new Map(pages.map(page => [page.title, page]))
  const outgoing = new Map(pages.map(page => [page.id, new Set()]))
  const neighbors = new Map(pages.map(page => [page.id, new Set()]))

  for (const page of pages) {
    for (const title of extractLinks(`${page.title}\n${page.body}`)) {
      const target = byTitle.get(title)
      if (!target) continue
      outgoing.get(page.id).add(target.id)
      if (target.id !== page.id) {
        neighbors.get(page.id).add(target.id)
        neighbors.get(target.id).add(page.id)
      }
    }
  }
  return { outgoing, neighbors }
}

function pageRank(pages, outgoing, iterations = 40, damping = 0.85) {
  const count = pages.length
  if (!count) return new Map()
  let ranks = new Map(pages.map(page => [page.id, 1 / count]))
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const dangling = pages.reduce((sum, page) => outgoing.get(page.id).size ? sum : sum + ranks.get(page.id), 0)
    const next = new Map(pages.map(page => [page.id, (1 - damping) / count + damping * dangling / count]))
    for (const page of pages) {
      const targets = outgoing.get(page.id)
      if (!targets.size) continue
      const share = damping * ranks.get(page.id) / targets.size
      for (const targetId of targets) next.set(targetId, next.get(targetId) + share)
    }
    ranks = next
  }
  return ranks
}

function sortPages(pages, sort, ranks) {
  return [...pages].sort((a, b) => {
    if (sort === 'title') return a.title.localeCompare(b.title, 'ja')
    if (sort === 'pagerank') return (ranks.get(b.id) - ranks.get(a.id)) || a.title.localeCompare(b.title, 'ja')
    return b.updated_at.localeCompare(a.updated_at) || a.title.localeCompare(b.title, 'ja')
  })
}

function pageSummary(page, ranks) {
  return { id: page.id, title: page.title, updated_at: page.updated_at, pagerank: ranks.get(page.id) || 0 }
}

function graphState() {
  const pages = loadPages()
  const graph = buildGraph(pages)
  return { pages, ...graph, ranks: pageRank(pages, graph.outgoing) }
}

function buildRelations(state, id, sort = 'updated') {
  const page = state.pages.find(item => item.id === id)
  if (!page) return null
  const directIds = state.neighbors.get(id)
  const secondIds = new Set()
  for (const directId of directIds) {
    for (const candidateId of state.neighbors.get(directId)) {
      if (candidateId !== id && !directIds.has(candidateId)) secondIds.add(candidateId)
    }
  }
  const select = ids => sortPages(state.pages.filter(item => ids.has(item.id)), sort, state.ranks).map(item => pageSummary(item, state.ranks))
  const links = select(directIds)
  const twoHopGroups = links.map(via => {
    const candidateIds = new Set([...state.neighbors.get(via.id)].filter(candidateId => candidateId !== id && !directIds.has(candidateId)))
    return { via, pages: select(candidateIds) }
  }).filter(group => group.pages.length)
  return { links, twoHop: select(secondIds), twoHopGroups }
}

function relations(id, sort = 'updated') {
  return buildRelations(graphState(), id, sort)
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  response.end(body)
}

async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 2_000_000) throw new Error('リクエストが大きすぎる')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

function serveStatic(response, fileName, contentType) {
  fs.readFile(path.join(PUBLIC_DIR, fileName), (error, body) => {
    if (error) return sendJson(response, 404, { error: '見つかりません' })
    response.writeHead(200, { 'content-type': contentType, 'content-length': body.length })
    response.end(body)
  })
}

async function handler(request, response) {
  try {
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`)
    if (request.method === 'GET' && url.pathname === '/api/pages') {
      const state = graphState()
      const query = (url.searchParams.get('q') || '').toLocaleLowerCase('ja')
      const filtered = state.pages.filter(page => page.title.toLocaleLowerCase('ja').includes(query))
      const pages = sortPages(filtered, url.searchParams.get('sort'), state.ranks).map(page => pageSummary(page, state.ranks))
      return sendJson(response, 200, { pages })
    }
    if (request.method === 'POST' && url.pathname === '/api/pages') {
      const input = await readJson(request)
      const title = String(input.title || '').trim()
      if (!title) return sendJson(response, 400, { error: 'タイトルを入力してください' })
      const pages = loadPages()
      if (pages.some(page => page.title === title)) return sendJson(response, 409, { error: '同じタイトルのページがあります' })
      const now = new Date().toISOString()
      const page = { id: crypto.randomUUID(), title, body: String(input.body || ''), created_at: now, updated_at: now }
      savePage(page)
      return sendJson(response, 201, page)
    }
    const pageMatch = url.pathname.match(/^\/api\/pages\/([a-f0-9-]+)$/i)
    if (pageMatch && request.method === 'GET') {
      const page = loadPages().find(item => item.id === pageMatch[1])
      return page ? sendJson(response, 200, page) : sendJson(response, 404, { error: 'ページがありません' })
    }
    if (pageMatch && request.method === 'PUT') {
      const pages = loadPages()
      const page = pages.find(item => item.id === pageMatch[1])
      if (!page) return sendJson(response, 404, { error: 'ページがありません' })
      const input = await readJson(request)
      const title = String(input.title || '').trim()
      if (!title) return sendJson(response, 400, { error: 'タイトルを入力してください' })
      if (pages.some(item => item.id !== page.id && item.title === title)) return sendJson(response, 409, { error: '同じタイトルのページがあります' })
      const updated = { ...page, title, body: String(input.body || ''), updated_at: new Date().toISOString() }
      savePage(updated)
      return sendJson(response, 200, updated)
    }
    const relationMatch = url.pathname.match(/^\/api\/pages\/([a-f0-9-]+)\/relations$/i)
    if (relationMatch && request.method === 'GET') {
      const value = relations(relationMatch[1], url.searchParams.get('sort'))
      return value ? sendJson(response, 200, value) : sendJson(response, 404, { error: 'ページがありません' })
    }
    const previewMatch = url.pathname.match(/^\/api\/pages\/([a-f0-9-]+)\/relations-preview$/i)
    if (previewMatch && request.method === 'POST') {
      const state = graphState()
      const index = state.pages.findIndex(item => item.id === previewMatch[1])
      if (index < 0) return sendJson(response, 404, { error: 'ページがありません' })
      const input = await readJson(request)
      state.pages[index] = {
        ...state.pages[index],
        title: String(input.title || '').trim(),
        body: String(input.body || '')
      }
      const graph = buildGraph(state.pages)
      state.outgoing = graph.outgoing
      state.neighbors = graph.neighbors
      state.ranks = pageRank(state.pages, graph.outgoing)
      return sendJson(response, 200, buildRelations(state, previewMatch[1], String(input.sort || 'updated')))
    }
    if (request.method === 'GET' && url.pathname === '/app.js') return serveStatic(response, 'app.js', 'text/javascript; charset=utf-8')
    if (request.method === 'GET' && url.pathname === '/style.css') return serveStatic(response, 'style.css', 'text/css; charset=utf-8')
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/page/new' || /^\/page\/[a-f0-9-]+$/i.test(url.pathname))) {
      return serveStatic(response, 'index.html', 'text/html; charset=utf-8')
    }
    sendJson(response, 404, { error: '見つかりません' })
  } catch (error) {
    sendJson(response, error instanceof SyntaxError ? 400 : 500, { error: error.message })
  }
}

if (require.main === module) {
  http.createServer(handler).listen(PORT, '127.0.0.1', () => {
    console.log(`myws: http://localhost:${PORT}`)
  })
}

module.exports = { extractLinks, serializePage, parsePage, buildGraph, pageRank, sortPages, buildRelations, relations, handler }
