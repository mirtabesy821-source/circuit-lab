import styles from './XiaoluActor.module.css'

export type XiaoluPose = 'idle' | 'listening' | 'thinking' | 'speaking' | 'working'

export function XiaoluActor({ pose }: { pose: XiaoluPose }) {
  return <span className={styles.actor} data-pose={pose} aria-hidden="true" />
}
