'use client'

import { useId } from 'react'

// A labelled text input for the checkout form. The label is tied to the input
// with useId: before this, the label was a bare sibling and no field had an
// accessible name (tests/checkout-field.test.tsx guards it).
export default function Field({
  label,
  value,
  onChange,
  onBlur,
  type = 'text',
  required = false,
  autoComplete,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  onBlur?: () => void
  type?: string
  required?: boolean
  autoComplete?: string
}) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-gray-600">{label}</label>
      <input
        id={id}
        type={type}
        autoComplete={autoComplete}
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        className="block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
      />
    </div>
  )
}
