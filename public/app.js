'use strict'

const app = document.querySelector('#app')
const sortKey = 'myws-sort'
const getSort = () => localStorage.getItem(sortKey) || 'updated'
const escapeHtml = value => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

function linkify(value) {
  let output = '', last = 0
  for (const match of value.matchAll(/(?<!\[)\[([^\[\]\r\n]+)\](?!\])/gu)) {
    output += escapeHtml(value.slice(last, match.index))
    const title = match[1].trim()
    output += title ? `<a href="/page/new?title=${encodeURIComponent(title)}">${escapeHtml(title)}</a>` : escapeHtml(match[0])
    last = match.index + match[0].length
  }
  return output + escapeHtml(value.slice(last))
}

function sortSelect() {
  return `<label>並び替え <select id="sort"><option value="updated">更新日時順</option><option value="title">タイトル順</option><option value="pagerank">PageRank順</option></select></label>`
}

async function api(url, options) {
  const response = await fetch(url, options)
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || '処理に失敗しました')
  return value
}

function bindSort(callback) {
  const select = document.querySelector('#sort')
  select.value = getSort()
  select.addEventListener('change', () => { localStorage.setItem(sortKey, select.value); callback() })
}

async function home() {
  const query = new URLSearchParams(location.search).get('q') || ''
  app.innerHTML = `<h1>myws</h1><div class="toolbar"><input id="search" type="search" aria-label="検索" placeholder="検索" value="${escapeHtml(query)}">${sortSelect()}<a href="/page/new"><button type="button">新しいページ</button></a></div><ul id="pages" class="page-list"></ul>`
  const search = document.querySelector('#search')
  let timer
  const load = async () => {
    const url = new URL(location.href)
    search.value ? url.searchParams.set('q', search.value) : url.searchParams.delete('q')
    history.replaceState(null, '', url)
    const result = await api(`/api/pages?q=${encodeURIComponent(search.value)}&sort=${getSort()}`)
    document.querySelector('#pages').innerHTML = result.pages.length ? result.pages.map(page => `<li><a href="/page/${page.id}">${escapeHtml(page.title)}</a></li>`).join('') : '<li class="empty">ページがありません</li>'
  }
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 100) })
  bindSort(load)
  await load()
}

function relationList(items) {
  return items.length ? `<ul class="page-list">${items.map(page => `<li><a href="/page/${page.id}">${escapeHtml(page.title)}</a></li>`).join('')}</ul>` : '<p class="empty">ページがありません</p>'
}

function linksWithSearch(items, groups, openViaId, queries) {
  if (!items.length) return '<p class="empty">ページがありません</p>'
  const byVia = new Map(groups.map(group => [group.via.id, group.pages]))
  return `<ul class="page-list links-list">${items.map(page => {
    const open = page.id === openViaId
    const query = queries.get(page.id) || ''
    const filtered = (byVia.get(page.id) || []).filter(item => item.title.toLocaleLowerCase('ja').includes(query.toLocaleLowerCase('ja')))
    const results = open ? `<div class="link-results"><input type="search" class="link-filter" data-via-id="${page.id}" placeholder="2-hop linksを検索" value="${escapeHtml(query)}"><div class="link-results-list">${relationList(filtered)}</div></div>` : ''
    return `<li><div class="link-row" data-via-id="${page.id}"><a href="/page/${page.id}">${escapeHtml(page.title)}</a><button type="button" class="link-toggle" aria-expanded="${open}">${open ? '∧' : '∨'}</button></div>${results}</li>`
  }).join('')}</ul>`
}

function indentation(line) {
  const prefix = line.match(/^[ \t　]+/u)?.[0] || ''
  return { depth: [...prefix].length, text: line.slice(prefix.length) }
}

function previewHtml(text) {
  return text.split('\n').map((line, index) => {
    if (!index) return `<div class="editor-line title-line" data-index="0">${line ? linkify(line) : '<span class="placeholder">タイトル</span>'}</div>`
    const value = indentation(line)
    return `<div class="editor-line${value.depth && value.text ? ' indented' : ''}" data-index="${index}" style="--indent:${value.depth}">${value.text ? linkify(value.text) : '<br>'}</div>`
  }).join('')
}

async function editor(initialPage = null) {
  let page = initialPage
  let saveTimer, relationTimer, saving = false, saveAgain = false, relationsLoading = false
  let relationValue = { links: [], twoHopGroups: [] }, openViaId = null
  const linkQueries = new Map()
  const initialText = page ? `${page.title}\n${page.body}` : `${new URLSearchParams(location.search).get('title') || ''}\n`

  app.innerHTML = `<a class="back" href="/">Home</a><div id="preview" class="editor-preview"></div><textarea id="text-editor" class="text-editor" spellcheck="false"></textarea><div class="page-tools"><span id="save-status"></span>${sortSelect()}</div><p id="error" class="error"></p><div id="relations"></div>`
  const preview = document.querySelector('#preview'), textarea = document.querySelector('#text-editor')
  const status = document.querySelector('#save-status'), errorElement = document.querySelector('#error'), relationsElement = document.querySelector('#relations')
  textarea.value = initialText

  const showPreview = () => { preview.innerHTML = previewHtml(textarea.value); preview.hidden = false; textarea.hidden = true }
  const showEditor = index => {
    preview.hidden = true; textarea.hidden = false; textarea.focus()
    const rows = textarea.value.split('\n')
    const offset = rows.slice(0, index).reduce((sum, row) => sum + row.length + 1, 0) + (rows[index]?.length || 0)
    textarea.setSelectionRange(offset, offset)
  }
  const drawRelations = async (usePreview = status.textContent === '未保存') => {
    if (!page || relationsLoading) return
    relationsLoading = true
    try {
      const rows = textarea.value.split('\n')
      const value = usePreview ? await api(`/api/pages/${page.id}/relations-preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: rows[0], body: rows.slice(1).join('\n'), sort: getSort() }) }) : await api(`/api/pages/${page.id}/relations?sort=${getSort()}`)
      relationValue = value
      relationsElement.innerHTML = `<h2>Links</h2>${linksWithSearch(value.links, value.twoHopGroups, openViaId, linkQueries)}`
    } finally { relationsLoading = false }
  }
  const save = async () => {
    if (saving) { saveAgain = true; return }
    const rows = textarea.value.split('\n'), title = rows[0].trim()
    if (!title) return
    saving = true; status.textContent = '保存中'; errorElement.textContent = ''
    try {
      page = await api(page ? `/api/pages/${page.id}` : '/api/pages', { method: page ? 'PUT' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, body: rows.slice(1).join('\n') }) })
      if (location.pathname === '/page/new') history.replaceState(null, '', `/page/${page.id}`)
      status.textContent = '保存済み'; document.title = `${page.title} - myws`; drawRelations(false).catch(() => {})
    } catch (error) { status.textContent = '未保存'; errorElement.textContent = error.message }
    finally { saving = false; if (saveAgain) { saveAgain = false; save() } }
  }
  const changed = () => {
    status.textContent = '未保存'; clearTimeout(saveTimer); saveTimer = setTimeout(save, 500)
    clearTimeout(relationTimer); relationTimer = setTimeout(() => drawRelations(true).catch(() => {}), 60)
  }

  preview.addEventListener('click', event => { if (!event.target.closest('a')) { const line = event.target.closest('.editor-line'); if (line) showEditor(Number(line.dataset.index)) } })
  textarea.addEventListener('input', changed)
  textarea.addEventListener('blur', event => { if (!event.relatedTarget?.closest('#relations')) showPreview() })
  textarea.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return
    event.preventDefault()
    textarea.setRangeText('\t', textarea.selectionStart, textarea.selectionEnd, 'end')
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '\t' }))
  })
  relationsElement.addEventListener('click', event => {
    if (event.target.closest('.link-row a')) return
    const row = event.target.closest('.link-row'); if (!row) return
    openViaId = openViaId === row.dataset.viaId ? null : row.dataset.viaId
    relationsElement.innerHTML = `<h2>Links</h2>${linksWithSearch(relationValue.links, relationValue.twoHopGroups, openViaId, linkQueries)}`
    if (openViaId) relationsElement.querySelector('.link-filter')?.focus()
  })
  relationsElement.addEventListener('input', event => {
    const input = event.target.closest('.link-filter'); if (!input) return
    linkQueries.set(input.dataset.viaId, input.value)
    const group = relationValue.twoHopGroups.find(item => item.via.id === input.dataset.viaId)
    const filtered = (group?.pages || []).filter(item => item.title.toLocaleLowerCase('ja').includes(input.value.toLocaleLowerCase('ja')))
    input.parentElement.querySelector('.link-results-list').innerHTML = relationList(filtered)
  })

  showPreview(); bindSort(drawRelations); await drawRelations(false)
  setInterval(() => { if (!document.hidden) drawRelations().catch(() => {}) }, 2000)
}

async function start() {
  try {
    const match = location.pathname.match(/^\/page\/([a-f0-9-]+)$/i)
    if (location.pathname === '/page/new') {
      const title = new URLSearchParams(location.search).get('title')
      if (title) {
        const result = await api(`/api/pages?q=${encodeURIComponent(title)}&sort=title`), existing = result.pages.find(page => page.title === title)
        if (existing) return location.replace(`/page/${existing.id}`)
        const created = await api('/api/pages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title, body: '' }) })
        history.replaceState(null, '', `/page/${created.id}`); return await editor(created)
      }
      return editor()
    }
    if (match) return await editor(await api(`/api/pages/${match[1]}`))
    await home()
  } catch (error) { app.innerHTML = `<a class="back" href="/">Home</a><p class="error">${escapeHtml(error.message)}</p>` }
}

start()
