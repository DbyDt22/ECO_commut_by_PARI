// A binary min-heap (priority queue) keyed by a numeric priority.
//
// Dijkstra repeatedly needs "the unvisited node with the smallest tentative
// cost". A plain array scan makes that O(n) per step → O(n²) overall. A
// binary heap makes pop and push O(log n), which is what keeps the router
// fast on a city-sized graph. This is hand-written rather than pulled from a
// library so the whole routing path is our own code.

type HeapEntry<T> = {
  value: T;
  priority: number;
};

export class MinHeap<T> {
  private readonly heap: HeapEntry<T>[] = [];

  get size(): number {
    return this.heap.length;
  }

  isEmpty(): boolean {
    return this.heap.length === 0;
  }

  push(value: T, priority: number): void {
    this.heap.push({ value, priority });
    this.bubbleUp(this.heap.length - 1);
  }

  // Removes and returns the value with the smallest priority, or undefined
  // if the heap is empty.
  pop(): T | undefined {
    if (this.heap.length === 0) {
      return undefined;
    }

    const top = this.heap[0];
    const last = this.heap.pop()!;

    if (this.heap.length > 0) {
      this.heap[0] = last;
      this.bubbleDown(0);
    }

    return top.value;
  }

  private bubbleUp(index: number): void {
    let current = index;

    while (current > 0) {
      const parent = (current - 1) >> 1;

      if (this.heap[current].priority >= this.heap[parent].priority) {
        break;
      }

      this.swap(current, parent);
      current = parent;
    }
  }

  private bubbleDown(index: number): void {
    const length = this.heap.length;
    let current = index;

    for (;;) {
      const left = current * 2 + 1;
      const right = current * 2 + 2;
      let smallest = current;

      if (
        left < length &&
        this.heap[left].priority < this.heap[smallest].priority
      ) {
        smallest = left;
      }

      if (
        right < length &&
        this.heap[right].priority < this.heap[smallest].priority
      ) {
        smallest = right;
      }

      if (smallest === current) {
        break;
      }

      this.swap(current, smallest);
      current = smallest;
    }
  }

  private swap(a: number, b: number): void {
    const temp = this.heap[a];
    this.heap[a] = this.heap[b];
    this.heap[b] = temp;
  }
}
