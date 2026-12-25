import type { Interval } from './utilities/slotUtils.js'

type Cursor = {
  source: Iterator<Interval>
  slot: Interval
  resources: string[]
  order: number
}

function earlier(a: Cursor, b: Cursor) {
  const delta = a.slot.start.getTime() - b.slot.start.getTime()
  return delta < 0 || (delta === 0 && a.order < b.order)
}

// One head per open shift iterator. Equal instants retain date and group preference.
export function slotMerge() {
  const heap: Cursor[] = []
  let order = 0

  function add(source: Iterator<Interval>, resources: string[]) {
    const next = source.next()
    if (next.done) return
    const cursor = { source, resources, slot: next.value, order: order++ }
    let i = heap.length
    while (i > 0) {
      const parent = (i - 1) >>> 1
      if (!earlier(cursor, heap[parent])) break
      heap[i] = heap[parent]
      i = parent
    }
    heap[i] = cursor
  }

  function* before(boundary: number) {
    while (heap.length && heap[0].slot.start.getTime() < boundary) {
      const head = heap[0]
      yield { ...head.slot, resources: head.resources }
      // Advance only on demand. A caller stopping at its limit pays no further work.
      const next = head.source.next()
      const replacement = next.done ? heap.pop()! : head
      if (!next.done) head.slot = next.value
      if (!heap.length) return
      let i = 0
      while (2 * i + 1 < heap.length) {
        let child = 2 * i + 1
        if (child + 1 < heap.length && earlier(heap[child + 1], heap[child])) child++
        if (!earlier(heap[child], replacement)) break
        heap[i] = heap[child]
        i = child
      }
      heap[i] = replacement
    }
  }
  return { add, before }
}
