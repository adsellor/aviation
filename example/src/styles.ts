import { StyleSheet } from 'react-native';

export const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#101214',
  },
  screen: {
    gap: 18,
    padding: 18,
    paddingBottom: 48,
  },
  tabRow: {
    paddingHorizontal: 18,
    paddingTop: 12,
  },
  loading: {
    alignItems: 'center',
    flex: 1,
    gap: 16,
    justifyContent: 'center',
    padding: 24,
  },
  loadingText: {
    color: '#dce4df',
    fontSize: 15,
    fontWeight: '600',
  },
  errorTitle: {
    color: '#ff9aa8',
    fontSize: 22,
    fontWeight: '800',
  },
  errorBody: {
    color: '#dce4df',
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  eyebrow: {
    color: '#8b9690',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0,
    textTransform: 'uppercase',
  },
  title: {
    color: '#f7fff9',
    fontSize: 34,
    fontWeight: '900',
    letterSpacing: 0,
  },
  routeButtons: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 10,
  },
  nativeRouteButton: {
    backgroundColor: '#22272b',
    borderRadius: 8,
    height: 42,
    width: 42,
  },
  hero: {
    gap: 18,
  },
  artworkFrame: {
    aspectRatio: 1,
    backgroundColor: '#171b1f',
    borderRadius: 8,
    borderWidth: 1,
    overflow: 'hidden',
    width: '100%',
  },
  artwork: {
    height: '100%',
    width: '100%',
  },
  video: {
    height: '100%',
    width: '100%',
  },
  modeBadge: {
    backgroundColor: 'rgba(16,18,20,0.72)',
    borderRadius: 6,
    bottom: 12,
    left: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
    position: 'absolute',
  },
  modeBadgeText: {
    color: '#f7fff9',
    fontSize: 12,
    fontWeight: '700',
  },
  nowPlaying: {
    gap: 12,
  },
  trackKicker: {
    color: '#2ee59d',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0,
    textTransform: 'uppercase',
  },
  trackTitle: {
    color: '#f7fff9',
    fontSize: 28,
    fontWeight: '900',
    letterSpacing: 0,
  },
  trackArtist: {
    color: '#b8c2bd',
    fontSize: 16,
    fontWeight: '600',
  },
  progressTrack: {
    backgroundColor: '#2b3136',
    borderRadius: 999,
    flexDirection: 'row',
    height: 8,
    overflow: 'hidden',
  },
  progressFill: {
    backgroundColor: '#2ee59d',
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  secondaryText: {
    color: '#9aa6a0',
    fontSize: 12,
    fontWeight: '600',
  },
  notice: {
    backgroundColor: '#1d332b',
    borderColor: '#2ee59d',
    borderRadius: 8,
    borderWidth: 1,
    padding: 12,
  },
  notice_error: {
    backgroundColor: '#3a2026',
    borderColor: '#ff7a90',
  },
  noticeText: {
    color: '#f7fff9',
    fontSize: 13,
    fontWeight: '600',
  },
  section: {
    gap: 12,
  },
  sectionHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    color: '#f7fff9',
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: 0,
  },
  pill: {
    backgroundColor: '#22272b',
    borderRadius: 6,
    color: '#dce4df',
    fontSize: 12,
    fontWeight: '800',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  segmented: {
    backgroundColor: '#171b1f',
    borderRadius: 8,
    flexDirection: 'row',
    gap: 4,
    padding: 4,
  },
  segment: {
    alignItems: 'center',
    borderRadius: 6,
    flex: 1,
    justifyContent: 'center',
    minHeight: 36,
    paddingHorizontal: 8,
  },
  segment_selected: {
    backgroundColor: '#2ee59d',
  },
  segmentText: {
    color: '#aab5af',
    fontSize: 12,
    fontWeight: '800',
  },
  segmentText_selected: {
    color: '#0f1713',
  },
  playlist: {
    gap: 8,
  },
  playlistItem: {
    alignItems: 'center',
    backgroundColor: '#171b1f',
    borderColor: '#262d32',
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 12,
    minHeight: 68,
    padding: 8,
  },
  playlistItem_selected: {
    backgroundColor: '#1f2d29',
    borderColor: '#2ee59d',
  },
  playlistArt: {
    borderRadius: 6,
    height: 52,
    width: 52,
  },
  playlistCopy: {
    flex: 1,
    gap: 3,
  },
  playlistTitle: {
    color: '#f7fff9',
    fontSize: 14,
    fontWeight: '800',
  },
  mediaKind: {
    fontSize: 12,
    fontWeight: '900',
    textTransform: 'uppercase',
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  buttonGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  button: {
    alignItems: 'center',
    backgroundColor: '#22272b',
    borderColor: '#313940',
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
    minHeight: 40,
    minWidth: 96,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  button_default: {},
  button_primary: {
    backgroundColor: '#2ee59d',
    borderColor: '#2ee59d',
  },
  button_danger: {
    backgroundColor: '#3a2026',
    borderColor: '#ff7a90',
  },
  button_muted: {
    backgroundColor: '#171b1f',
  },
  button_disabled: {
    opacity: 0.46,
  },
  button_pressed: {
    opacity: 0.75,
  },
  buttonText: {
    color: '#f7fff9',
    fontSize: 13,
    fontWeight: '800',
  },
  textMuted: {
    color: '#8b9690',
  },
  controlRow: {
    gap: 8,
  },
  controlLabel: {
    color: '#cdd7d2',
    fontSize: 13,
    fontWeight: '800',
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  stat: {
    backgroundColor: '#171b1f',
    borderColor: '#262d32',
    borderRadius: 8,
    borderWidth: 1,
    flexGrow: 1,
    gap: 4,
    minHeight: 58,
    minWidth: 132,
    padding: 10,
  },
  statLabel: {
    color: '#7f8b85',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0,
    textTransform: 'uppercase',
  },
  statValue: {
    color: '#f7fff9',
    fontSize: 13,
    fontWeight: '800',
  },
  fullscreenControls: {
    backgroundColor: 'rgba(16,18,20,0.42)',
    flex: 1,
    justifyContent: 'space-between',
    padding: 24,
  },
  fullscreenTitle: {
    color: '#f7fff9',
    fontSize: 22,
    fontWeight: '900',
  },
});
