import { useCallback, useLayoutEffect, useRef, useState } from "react"

export function followStep(distance: number, elapsed: number, viewport: number, reducedMotion: boolean): number {
  if (reducedMotion || distance <= 2 || distance >= viewport) return distance
  return Math.max(1, distance * (1 - Math.exp(-elapsed / 52)))
}

export function useTimelineScroll(threadId: string, loaded: boolean, lastUser: string | undefined, activeTurn: string | undefined, populated: boolean) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [detached, setDetached] = useState(false)
  const [readingTurn, setReadingTurn] = useState<string>()
  const following = useRef(true)
  const frame = useRef<number | undefined>(undefined)
  const previousTop = useRef(0)

  const cancel = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current)
    frame.current = undefined
  }, [])

  const pause = useCallback(() => {
    cancel()
    following.current = false
    setDetached(true)
  }, [cancel])

  useLayoutEffect(() => {
    if (!detached) setReadingTurn(undefined)
    else if (activeTurn !== undefined) setReadingTurn(activeTurn)
  }, [detached, activeTurn])

  const alignEnd = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    previousTop.current = el.scrollTop
  }, [])

  const jump = useCallback(() => {
    cancel()
    following.current = true
    setDetached(false)
    setReadingTurn(undefined)
    alignEnd()
  }, [cancel, alignEnd])

  useLayoutEffect(jump, [jump, threadId, loaded, lastUser, populated])
  // Returning to live output can replace many rows with one summary in this commit.
  useLayoutEffect(() => {
    if (!detached && readingTurn === undefined) alignEnd()
  }, [alignEnd, detached, readingTurn])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)")
    let lastTime = 0
    const advance = (now: number) => {
      frame.current = undefined
      if (!following.current) return
      const top = el.scrollTop
      const gap = el.scrollHeight - el.clientHeight - top
      if (gap <= 1) return
      if (top < previousTop.current - 1) {
        pause()
        return
      }
      const step = followStep(gap, lastTime ? now - lastTime : 16, el.clientHeight, motion.matches)
      lastTime = now
      el.scrollTop = top + step
      previousTop.current = el.scrollTop
      if (step < gap && el.scrollTop > top) frame.current = requestAnimationFrame(advance)
    }
    const resize = () => {
      if (!following.current || frame.current !== undefined) return
      lastTime = 0
      frame.current = requestAnimationFrame(advance)
    }
    const scroll = () => {
      const top = el.scrollTop
      const end = el.scrollHeight - el.clientHeight - top <= 1
      if (end && !following.current) {
        following.current = true
        setDetached(false)
      } else if (!end && following.current && top < previousTop.current) pause()
      previousTop.current = top
    }
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && el.scrollTop > 0 && !event.ctrlKey) pause()
    }
    // The canvas grows with measured rows, while the viewport changes with the composer.
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    el.addEventListener("scroll", scroll)
    el.addEventListener("wheel", wheel, { passive: true })
    return () => {
      cancel()
      observer.disconnect()
      el.removeEventListener("scroll", scroll)
      el.removeEventListener("wheel", wheel)
    }
  }, [cancel, pause, populated, threadId])

  return { scrollRef, detached, readingTurn, pause, jump }
}
