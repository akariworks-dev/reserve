import type { TimeWindow } from './plan.js'

type Source = Iterator<TimeWindow, void, number | undefined>

type Cursor = {
  source: Source
  cost: number
  slot: TimeWindow
  resources: string[]
  order: number
}

function earlier(a: Cursor, b: Cursor) {
  const delta = a.slot.start - b.slot.start
  return delta < 0 || (delta === 0 && a.order < b.order)
}

// One head per open shift iterator. Equal instants retain date and group preference.
export function slotMerge(
  accept: (slot: TimeWindow, cost: number) => boolean, minimum?: () => number,
) {
  const heap: Cursor[] = []
  let order = 0

  function advance(source: Source, cost: number) {
    let next = source.next(minimum?.())
    while (!next.done && !accept(next.value, cost)) next = source.next()
    return next.value
  }

  function add(source: Source, resources: string[], cost: number) {
    const slot = advance(source, cost)
    if (!slot) return
    const cursor = { source, resources, slot, cost, order: order++ }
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
    while (heap.length && heap[0].slot.start < boundary) {
      const head = heap[0]
      // Other heads may still precede the bound raised after the last yield.
      const { start, end } = head.slot
      if (!minimum || start >= minimum()) yield { start, end, resources: head.resources }
      // Advance only on demand. A caller stopping at its limit pays no further work.
      const slot = advance(head.source, head.cost)
      const replacement = slot ? head : heap.pop()!
      if (slot) head.slot = slot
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
