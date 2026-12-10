'use client'

import { useState, useId } from 'react'
import Link from 'next/link'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'
import InviteCell, { type AccountInfo } from './InviteCell'

interface Customer {
  id: string
  email: string
  name: string | null
  company: string | null
  discount_percent: number
  price_tier_code: string | null
  assigned_rep_email?: string | null
  notes: string | null
  created_at: string
  updated_at: string
  order_count: number
}

interface TierOption {
  code: string
  label: string
}

interface AddForm {
  email: string
  name: string
  company: string
  price_tier_code: string
  assigned_rep_email: string
  notes: string
}

const EMPTY_FORM: AddForm = { email: '', name: '', company: '', price_tier_code: '', assigned_rep_email: '', notes: '' }

export default function CustomerTable({ initialCustomers, tiers, reps = [], topPanel, accounts = {}, invites = {} }: {
  initialCustomers: Customer[]
  tiers: TierOption[]
  reps?: string[]
  topPanel?: React.ReactNode
  /** Website accounts by lowercased email (InviteCell). */
  accounts?: Record<string, AccountInfo>
  /** Last invite sent, by lowercased email. */
  invites?: Record<string, string>
}) {
  const fid = useId()
  const [customers, setCustomers] = useState<Customer[]>(initialCustomers)
  const [adding, setAdding] = useState(false)
  const [addForm, setAddForm] = useState<AddForm>(EMPTY_FORM)
  const [addError, setAddError] = useState<string | null>(null)
  const [addSaving, setAddSaving] = useState(false)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<Partial<AddForm>>({})
  const [editError, setEditError] = useState<string | null>(null)
  const [editSaving, setEditSaving] = useState(false)

  // Search (2026-12-10): company, name, email, tier, rep or notes, as you type.
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const tierLabel = (code: string | null) => (code ? tiers.find(t => t.code === code)?.label ?? code : '')
  const shown = q
    ? customers.filter(c => [c.company, c.name, c.email, c.assigned_rep_email, c.notes, tierLabel(c.price_tier_code)].some(v => (v ?? '').toLowerCase().includes(q)))
    : customers

  // ---- Add ----------------------------------------------------------------

  async function handleAdd() {
    setAddError(null)
    if (!addForm.email.trim()) {
      setAddError('Email is required.')
      return
    }

    setAddSaving(true)
    try {
      const res = await fetch('/admin/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: addForm.email.trim(),
          name: addForm.name.trim() || null,
          company: addForm.company.trim() || null,
          price_tier_code: addForm.price_tier_code || null,
          ...(addForm.assigned_rep_email ? { assigned_rep_email: addForm.assigned_rep_email } : {}),
          notes: addForm.notes.trim() || null,
        }),
      })
      const err = await readApiError(res, 'Failed to save.')
      if (err) {
        setAddError(err)
        return
      }
      const json = await res.json()
      if (json.customer) {
        setCustomers(prev => [...prev, json.customer as Customer])
      }
      setAdding(false)
      setAddForm(EMPTY_FORM)
    } catch {
      setAddError(TRANSPORT_ERROR)
    } finally {
      setAddSaving(false)
    }
  }

  // ---- Edit ---------------------------------------------------------------

  function startEdit(c: Customer) {
    setEditingId(c.id)
    setEditForm({
      name: c.name ?? '',
      company: c.company ?? '',
      price_tier_code: c.price_tier_code ?? '',
      assigned_rep_email: c.assigned_rep_email ?? '',
      notes: c.notes ?? '',
    })
    setEditError(null)
  }

  async function handleSaveEdit(id: string) {
    setEditError(null)

    setEditSaving(true)
    // Only sent when it changed, so other edits still save before migration 0092.
    const before = customers.find(c => c.id === id)?.assigned_rep_email ?? ''
    const repChanged = (editForm.assigned_rep_email ?? '') !== before
    try {
      const res = await fetch('/admin/api/customers', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          name: editForm.name?.trim() || null,
          company: editForm.company?.trim() || null,
          price_tier_code: editForm.price_tier_code || null,
          ...(repChanged ? { assigned_rep_email: editForm.assigned_rep_email || null } : {}),
          notes: editForm.notes?.trim() || null,
        }),
      })
      const err = await readApiError(res, 'Failed to update.')
      if (err) {
        setEditError(err)
        return
      }
      setCustomers(prev =>
        prev.map(c =>
          c.id === id
            ? {
                ...c,
                name: editForm.name?.trim() || null,
                company: editForm.company?.trim() || null,
                price_tier_code: editForm.price_tier_code || null,
                assigned_rep_email: editForm.assigned_rep_email || null,
                notes: editForm.notes?.trim() || null,
              }
            : c
        )
      )
      setEditingId(null)
    } catch {
      setEditError(TRANSPORT_ERROR)
    } finally {
      setEditSaving(false)
    }
  }

  // ---- Delete -------------------------------------------------------------

  async function handleDelete(id: string, label: string) {
    if (!confirm(`Delete customer "${label}"? This cannot be undone.`)) return
    try {
      const res = await fetch(`/admin/api/customers?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      const err = await readApiError(res, 'Failed to delete.')
      if (err) {
        alert(err)
        return
      }
      setCustomers(prev => prev.filter(c => c.id !== id))
    } catch {
      alert(TRANSPORT_ERROR)
    }
  }

  // ---- Render -------------------------------------------------------------

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-7xl mx-auto px-4 py-10">
        {/* Back link */}
        <Link
          href="/admin"
          className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 mb-6 transition-colors"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          Back to Dashboard
        </Link>

        {/* Header row */}
        <div className="flex items-start justify-between mb-2">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Customer Profiles</h1>
            <p className="text-sm text-gray-500 mt-1">
              Manage buyer pricing. A customer&apos;s assigned price tier is applied automatically at checkout and while browsing, when they&apos;re signed in with that email.
            </p>
            <p className="text-sm text-gray-600 mt-1">
              New sign-ups without a profile are on <Link href="/admin/approvals" className="text-red-700 underline hover:text-red-800">Account approvals</Link>.
            </p>
          </div>
          <div className="flex items-center gap-3 mt-1 flex-shrink-0 ml-6">
            <span className="inline-flex items-center rounded-full bg-gray-100 px-3 py-1 text-sm font-medium text-gray-600">
              {customers.length} {customers.length === 1 ? 'customer' : 'customers'}
            </span>
            <button
              onClick={() => { setAdding(true); setAddForm(EMPTY_FORM); setAddError(null) }}
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 transition-colors"
            >
              Add customer
            </button>
          </div>
        </div>

        {/* Add form */}
        {topPanel}

        {adding && (
          <div className="mt-6 rounded-xl bg-white border border-gray-200 shadow-sm p-6">
            <h2 className="text-base font-semibold text-gray-900 mb-4">New Customer</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor={`${fid}-email`} className="block text-sm font-medium text-gray-700 mb-1">
                  Email <span className="text-red-500">*</span>
                </label>
                <input id={`${fid}-email`}
                  type="email"
                  value={addForm.email}
                  onChange={e => setAddForm(f => ({ ...f, email: e.target.value }))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  placeholder="buyer@company.com"
                />
              </div>
              <div>
                <label htmlFor={`${fid}-name`} className="block text-sm font-medium text-gray-700 mb-1">Name</label>
                <input id={`${fid}-name`}
                  type="text"
                  value={addForm.name}
                  onChange={e => setAddForm(f => ({ ...f, name: e.target.value }))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  placeholder="Jane Smith"
                />
              </div>
              <div>
                <label htmlFor={`${fid}-company`} className="block text-sm font-medium text-gray-700 mb-1">Company</label>
                <input id={`${fid}-company`}
                  type="text"
                  value={addForm.company}
                  onChange={e => setAddForm(f => ({ ...f, company: e.target.value }))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  placeholder="Acme Retail"
                />
              </div>
              <div>
                <label htmlFor={`${fid}-price-tier`} className="block text-sm font-medium text-gray-700 mb-1">Price Tier</label>
                <select id={`${fid}-price-tier`}
                  value={addForm.price_tier_code}
                  onChange={e => setAddForm(f => ({ ...f, price_tier_code: e.target.value }))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                >
                  <option value="">None</option>
                  {tiers.map(t => (
                    <option key={t.code} value={t.code}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${fid}-sales-rep`} className="block text-sm font-medium text-gray-700 mb-1">Sales rep</label>
                <select id={`${fid}-sales-rep`}
                  value={addForm.assigned_rep_email}
                  onChange={e => setAddForm(f => ({ ...f, assigned_rep_email: e.target.value }))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                >
                  <option value="">None</option>
                  {reps.map(r => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                  {/* A rep whose account was removed still shows, so saving doesn't silently clear it. */}
                  {addForm.assigned_rep_email && !reps.includes(addForm.assigned_rep_email) && <option value={addForm.assigned_rep_email}>{addForm.assigned_rep_email} (not an active rep)</option>}
                </select>
                <p className="mt-1 text-xs text-gray-500">New orders from this customer are assigned to this rep.</p>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${fid}-notes`} className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
                <textarea id={`${fid}-notes`}
                  value={addForm.notes}
                  onChange={e => setAddForm(f => ({ ...f, notes: e.target.value }))}
                  rows={2}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                  placeholder="Optional notes..."
                />
              </div>
            </div>
            {addError && (
              <p className="mt-3 text-sm text-red-600">{addError}</p>
            )}
            <div className="mt-4 flex gap-3">
              <button
                onClick={handleAdd}
                disabled={addSaving}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
              >
                {addSaving ? 'Saving…' : 'Save'}
              </button>
              <button
                onClick={() => { setAdding(false); setAddError(null) }}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Table */}
        <div className="mt-6 rounded-xl bg-white border border-gray-200 shadow-sm overflow-hidden">
          {customers.length === 0 ? (
            <div className="px-6 py-16 text-center">
              <p className="text-sm text-gray-500">
                No customer profiles yet. Add one above to start assigning buyer pricing.
              </p>
            </div>
          ) : (
            <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-4 py-3">
              <div className="flex items-center gap-2">
                <label htmlFor={`${fid}-search`} className="text-sm text-gray-700">Search</label>
                <input
                  id={`${fid}-search`}
                  type="search"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder="Name, company, email, tier or rep"
                  className="w-72 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 placeholder-gray-500"
                />
              </div>
              {q && <p className="text-sm text-gray-600">Showing {shown.length} of {customers.length} matching “{query.trim()}”</p>}
            </div>
            {/* Five wrapping columns instead of nine side by side, so the table
                fits the page without scrolling sideways (2026-12-10). */}
              <table className="w-full table-fixed text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                    <th className="w-[34%] px-4 py-3">Customer</th>
                    <th className="w-[20%] px-4 py-3">Website account</th>
                    <th className="w-[20%] px-4 py-3">Price tier &amp; rep</th>
                    <th className="w-[10%] px-4 py-3">Orders</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 align-top">
                  {shown.length === 0 && (
                    <tr><td colSpan={5} className="px-4 py-6 text-center text-sm text-gray-600">No customer matches “{query.trim()}”.</td></tr>
                  )}
                  {shown.map(c =>
                    editingId === c.id ? (
                      <tr key={c.id} className="bg-red-50">
                        <td className="px-4 py-3">
                          <div className="flex flex-col gap-1.5">
                            <input
                              type="text"
                              aria-label={`Company for ${c.email}`}
                              placeholder="Company"
                              value={editForm.company ?? ''}
                              onChange={e => setEditForm(f => ({ ...f, company: e.target.value }))}
                              className="w-full rounded border border-gray-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                            />
                            <input
                              type="text"
                              aria-label={`Name for ${c.email}`}
                              placeholder="Name"
                              value={editForm.name ?? ''}
                              onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))}
                              className="w-full rounded border border-gray-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                            />
                            <span className="break-words text-xs text-gray-500">{c.email}</span>
                            <input
                              type="text"
                              aria-label={`Notes for ${c.email}`}
                              placeholder="Notes"
                              value={editForm.notes ?? ''}
                              onChange={e => setEditForm(f => ({ ...f, notes: e.target.value }))}
                              className="w-full rounded border border-gray-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                            />
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <InviteCell compact email={c.email} account={accounts[c.email.toLowerCase()] ?? null} lastInviteAt={invites[c.email.toLowerCase()] ?? null} />
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col gap-1.5">
                            <select
                              aria-label={`Price tier for ${c.email}`}
                              value={editForm.price_tier_code ?? ''}
                              onChange={e => setEditForm(f => ({ ...f, price_tier_code: e.target.value }))}
                              className="w-full rounded border border-gray-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                            >
                              <option value="">No tier</option>
                              {tiers.map(t => (
                                <option key={t.code} value={t.code}>{t.label}</option>
                              ))}
                            </select>
                            <select
                              aria-label={`Sales rep for ${c.email}`}
                              value={editForm.assigned_rep_email ?? ''}
                              onChange={e => setEditForm(f => ({ ...f, assigned_rep_email: e.target.value }))}
                              className="w-full rounded border border-gray-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                            >
                              <option value="">No sales rep</option>
                              {reps.map(r => (
                                <option key={r} value={r}>{r}</option>
                              ))}
                              {/* A rep whose account was removed still shows, so saving doesn't silently clear it. */}
                              {editForm.assigned_rep_email && !reps.includes(editForm.assigned_rep_email) && <option value={editForm.assigned_rep_email}>{editForm.assigned_rep_email} (not an active rep)</option>}
                            </select>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-gray-500 text-xs">{c.order_count}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-2 flex-wrap">
                            {editError && (
                              <span className="text-xs text-red-600">{editError}</span>
                            )}
                            <button
                              onClick={() => handleSaveEdit(c.id)}
                              disabled={editSaving}
                              className="rounded bg-red-600 px-3 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
                            >
                              {editSaving ? 'Saving…' : 'Save'}
                            </button>
                            <button
                              onClick={() => setEditingId(null)}
                              className="rounded border border-gray-300 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                            >
                              Cancel
                            </button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      <tr key={c.id} className="hover:bg-gray-50 transition-colors">
                        <td className="px-4 py-3">
                          <span className="block font-medium text-gray-900">{c.company ?? c.name ?? c.email}</span>
                          {c.company && c.name && <span className="block text-gray-700">{c.name}</span>}
                          <span className="block break-words text-xs text-gray-600">{c.email}</span>
                          {c.notes && <span className="mt-1 block break-words text-xs text-gray-500">{c.notes}</span>}
                        </td>
                        <td className="px-4 py-3">
                          <InviteCell email={c.email} account={accounts[c.email.toLowerCase()] ?? null} lastInviteAt={invites[c.email.toLowerCase()] ?? null} />
                          <Link
                            href={`/admin/customers/order-guide?email=${encodeURIComponent(c.email)}`}
                            className="mt-1 block text-xs text-red-600 hover:text-red-700"
                          >
                            Order guide
                          </Link>
                        </td>
                        <td className="px-4 py-3">
                          {c.price_tier_code ? (
                            <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                              {tierLabel(c.price_tier_code)}
                            </span>
                          ) : (
                            <span className="text-xs text-gray-500">No tier</span>
                          )}
                          <span className="mt-1 block break-words text-xs text-gray-700">{c.assigned_rep_email ? `Rep: ${c.assigned_rep_email}` : 'No sales rep'}</span>
                        </td>
                        <td className="px-4 py-3">
                          {c.order_count > 0 ? (
                            <Link
                              href={`/admin/orders?email=${encodeURIComponent(c.email)}`}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 transition-colors"
                            >
                              {c.order_count} order{c.order_count !== 1 ? 's' : ''}
                            </Link>
                          ) : (
                            <span className="text-gray-500 text-xs">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              onClick={() => startEdit(c)}
                              className="rounded border border-gray-300 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => handleDelete(c.id, c.company ?? c.email)}
                              className="rounded border border-red-200 px-3 py-1 text-xs font-medium text-red-600 hover:bg-red-50 transition-colors"
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
