// Compile directly against internal views. None of these types is a public import.
import type { Transaction } from '@akariworks/reserve/storage'
import type {
  BookingWriter, CatalogWriter, DeliveryWriter, ImportWriter, LeaseWriter, QueueAppender,
} from '../engine/dist/capabilities.js'

function checkTransaction(tx: Transaction) {
  const booking: BookingWriter = tx
  const queue: QueueAppender = booking
  const lease: LeaseWriter = tx
  const delivery: DeliveryWriter = tx
  const catalog: CatalogWriter = tx
  const history: ImportWriter = tx

  void queue.appendDeliveries
  void lease.event
  void lease.deliveryWithEvent
  void delivery.queueHead
  // @ts-expect-error a lease cannot inspect or promote successors
  lease.queueHead
  // @ts-expect-error acknowledging an event cannot append booking deliveries
  delivery.appendDeliveries
  // @ts-expect-error delivery completion does not load the event again
  delivery.event
  // @ts-expect-error a combined event read also belongs only to lease acquisition
  delivery.deliveryWithEvent
  // @ts-expect-error a booking cannot edit the catalog
  booking.updateCatalog
  // @ts-expect-error catalog changes cannot write claims
  catalog.save
  // @ts-expect-error imports cannot publish new events
  history.enqueue
}
