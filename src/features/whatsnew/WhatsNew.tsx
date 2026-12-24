import { useEffect, useState } from 'react'
import packageJson from '../../../package.json'
import { useAuthStore } from '@/stores/authStore'
import Modal from '@/components/ui/Modal'
import Button from '@/components/ui/Button'

const VERSION = packageJson.version
const KEY = 'cajago_whatsnew_seen'

// Novedades de la versión actual. Al publicar una versión nueva, actualizar este texto.
const NEWS: { title: string; text: string }[] = [
  { title: 'Remito', text: 'Al terminar una venta y en el Historial de ventas hay un botón "Remito": documento de entrega sin precios, con espacio para la firma de quien recibe.' },
  { title: 'Total vendido por producto', text: 'Al buscar un producto en el Historial, ves cuántas unidades y cuánto dinero se vendió de cada uno desde la primera venta registrada (sin contar ventas anuladas).' },
  { title: 'Compras: el stock se carga solo', text: 'Al cargar una compra, los productos suman stock automáticamente. Si un artículo no está en tu catálogo, se crea como producto nuevo con su stock. Después podés ajustar su precio de venta en Productos.' },
  { title: 'Saldar todo', text: 'En Cuentas corrientes hay un botón "Saldar todo" que cierra la deuda completa del cliente de una sola vez.' },
  { title: 'Cuentas corrientes más fáciles', text: 'Nuevo cartel en el Inicio con lo que te deben, y una opción "Cuentas corrientes" en el menú. Muestra a quién cobrarle con botones "Ver cuenta" y "Cobrar". Adentro hay una guía de cómo funciona, y "Cobrar esta compra" te deja registrar pagos parciales.' },
  { title: 'Unir clientes repetidos', text: 'Si hay clientes con el mismo nombre o documento, en Clientes aparece un aviso para unirlos en uno solo sin perder ventas ni deuda.' },
  { title: 'Buscador de ventas sin filtros', text: 'En Historial de ventas, escribí un producto y aparecen todas las ventas, sin importar la fecha.' },
]

export default function WhatsNew() {
  const profile = useAuthStore((s) => s.profile)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!profile) return
    if (localStorage.getItem(KEY) !== VERSION) setOpen(true)
  }, [profile])

  function close() {
    localStorage.setItem(KEY, VERSION)
    setOpen(false)
  }

  return (
    <Modal open={open} onClose={close} title={`Novedades de CajaGo v${VERSION}`}>
      <div className="space-y-3 max-h-[60vh] overflow-y-auto">
        {NEWS.map((n) => (
          <div key={n.title}>
            <p className="text-sm font-bold text-foreground">{n.title}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{n.text}</p>
          </div>
        ))}
        <Button className="w-full" onClick={close}>Entendido</Button>
      </div>
    </Modal>
  )
}
