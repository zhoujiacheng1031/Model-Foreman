import { ForemanCat } from './foreman-cat'
import './foreman-brand.css'

export function ForemanBrand({ name = 'Foreman', compact = false }: { name?: string; compact?: boolean }) {
  return <span className={`foreman-brand${compact ? ' compact' : ''}`}><ForemanCat size={compact ? 28 : 40} /><b>{name}</b></span>
}
