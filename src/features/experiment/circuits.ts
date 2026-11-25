export type Topology = 'series' | 'parallel'

export const liveLoads = (
  topology: Topology,
  mainClosed: boolean,
  connected: readonly boolean[]
) => {
  const hasPath = mainClosed && (topology === 'parallel' || connected.every(Boolean))
  return connected.map((loadConnected) => hasPath && loadConnected)
}
