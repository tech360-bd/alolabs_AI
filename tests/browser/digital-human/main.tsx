import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import ThreeAvatarStage from '../../../src/components/digital-human/three-avatar-stage'
import LiveConversation from '../../../src/components/digital-human/live-conversation'
import './style.css'

function BrowserAcceptanceHarness() {
  const [stageMounted, setStageMounted] = useState(true)
  return (
    <main>
      <h1>Digital Human browser runtime acceptance</h1>
      <button type="button" onClick={() => setStageMounted((mounted) => !mounted)} data-testid="toggle-stage">
        {stageMounted ? 'Unmount stage' : 'Mount stage'}
      </button>
      {stageMounted && <ThreeAvatarStage />}
      <LiveConversation />
    </main>
  )
}

const root = document.getElementById('root')
if (!root) throw new Error('Browser acceptance root is missing')
createRoot(root).render(<BrowserAcceptanceHarness />)
