import React from 'react'

export const Switch = ({ label, checked, onChange, className = '', ...props }) => (
  <button type='button' role='switch' aria-checked={checked} className={`sb-switch ${className}`.trim()} onClick={() => onChange(!checked)} {...props}>
    <i aria-hidden='true' /><span>{label}</span>
  </button>
)
