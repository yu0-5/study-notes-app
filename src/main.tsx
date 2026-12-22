import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/base.css'
import { AccountRoot } from './features/account/AccountRoot'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AccountRoot />
  </StrictMode>,
)
