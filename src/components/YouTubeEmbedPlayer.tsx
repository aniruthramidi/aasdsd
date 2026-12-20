import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, spacing, typography } from '@/theme/tokens';

/**
 * Official YouTube IFrame embed, rendered INLINE wherever mounted:
 * large (16:9) inside the player screen, small inside the mini-player.
 * It must NOT be a root-layout absolute overlay: the player route is a
 * native modal on iOS, so anything mounted next to the root Stack sits
 * UNDER the modal and is invisible (the "no video box" bug). Only one
 * instance mounts at a time (MiniPlayer yields while player is expanded)
 * and playback resumes from the stored position on remount.
 * No stream extraction — playback is YouTube's own embed. This is the
 * default full-song player and is never hidden to play audio secretly:
 * only if the embed itself errors does playback fall back to the legal
 * 30-second preview, with this frame (and its error) still visible.
 */

function embedHtml(videoId: string, startSeconds: number, initialVolume: number): string {
  const safeId = videoId.replace(/[^A-Za-z0-9_-]/g, '');
  const start = Math.max(0, Math.floor(startSeconds));
  return `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<style>html,body{margin:0;padding:0;background:#000;height:100%;overflow:hidden}
#player{position:absolute;inset:0;width:100%;height:100%}</style></head>
<body><div id="player"></div>
<script src="https://www.youtube.com/iframe_api"></script>
<script>
var player=null, timer=null;
function post(obj){ if(window.ReactNativeWebView){ window.ReactNativeWebView.postMessage(JSON.stringify(obj)); } }
var vol=${Math.round(Math.min(1, Math.max(0, initialVolume)) * 100)};
function applyVolume(p){ try{ if(vol>0) p.unMute(); else p.mute(); p.setVolume(vol); }catch(e){} }
function unmutePlay(p){ applyVolume(p); p.playVideo(); }
function onYouTubeIframeAPIReady(){
  player=new YT.Player('player',{
    videoId:${JSON.stringify(safeId)},
    playerVars:{autoplay:1,playsinline:1,rel:0,controls:1,fs:1,iv_load_policy:3,start:${start}},
    events:{
      onReady:function(e){ post({type:'ready'}); unmutePlay(e.target); startTimer(); },
      onStateChange:function(e){
        post({type:'state',state:e.data});
        if(e.data===1){ applyVolume(e.target); }
      },
      onError:function(e){ post({type:'error',code:e.data}); }
    }
  });
}
function startTimer(){
  if(timer) clearInterval(timer);
  timer=setInterval(function(){
    if(player && player.getCurrentTime){
      post({type:'time',seconds:player.getCurrentTime()||0,duration:player.getDuration()||0});
    }
  },500);
}
window.__tunelyCmd=function(cmd,arg){
  if(!player) return;
  if(cmd==='play') unmutePlay(player);
  else if(cmd==='pause') player.pauseVideo();
  else if(cmd==='seek') player.seekTo(arg,true);
  else if(cmd==='volume'){ vol=arg; applyVolume(player); }
};
</script></body></html>`;
}

// react-native-webview's bundled types clash with RN 0.88's JSX types.
const EmbedWebView = WebView as unknown as ComponentType<Record<string, unknown>>;

const ERROR_MESSAGES: Record<number, string> = {
  2: 'Invalid video. Try another track.',
  5: 'YouTube player error. Try again or open in YouTube.',
  100: 'This video is unavailable or private.',
  101: 'The owner disabled embedding for this video. Open it in YouTube instead.',
  150: 'The owner disabled embedding for this video. Open it in YouTube instead.',
};

export function YouTubeEmbedPlayer({ variant }: { variant: 'expanded' | 'mini' }) {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playbackNonce = usePlayerStore((s) => s.playbackNonce);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekTargetMs = usePlayerStore((s) => s.seekTargetMs);
  const volume = usePlayerStore((s) => s.volume);
  const playbackError = usePlayerStore((s) => s.playbackError);
  const setPlayingFromEmbed = usePlayerStore((s) => s.setPlayingFromEmbed);
  const setPositionFromEmbed = usePlayerStore((s) => s.setPositionFromEmbed);
  const setPlaybackError = usePlayerStore((s) => s.setPlaybackError);
  const setPlaybackMode = usePlayerStore((s) => s.setPlaybackMode);
  const handleEmbedEnded = usePlayerStore((s) => s.handleEmbedEnded);

  const webRef = useRef<{ injectJavaScript: (js: string) => void } | null>(null);
  const readyRef = useRef(false);
  const failedKeyRef = useRef('');
  const [statusState, setStatusState] = useState<{
    key: string;
    status: 'loading' | 'ready' | 'error';
  }>({ key: '', status: 'loading' });

  const videoId = currentTrack?.source === 'youtube' ? currentTrack.id : null;
  const mountKey = `${videoId}-${playbackNonce}-${variant}`;

  // Resume position captured once per mount/track.
  const startSeconds = useMemo(
    () => (mountKey ? usePlayerStore.getState().positionMs / 1000 : 0),
    [mountKey],
  );
  const status = statusState.key === mountKey ? statusState.status : 'loading';
  const setStatus = (next: 'loading' | 'ready' | 'error') =>
    setStatusState({ key: mountKey, status: next });

  const inject = (cmd: string, arg = 0) => {
    webRef.current?.injectJavaScript(
      `window.__tunelyCmd && window.__tunelyCmd(${JSON.stringify(cmd)}, ${arg}); true;`,
    );
  };

  useEffect(() => {
    if (!videoId || !readyRef.current) return;
    if (failedKeyRef.current === mountKey) return;
    inject(isPlaying ? 'play' : 'pause');
  }, [isPlaying, videoId, mountKey]);

  useEffect(() => {
    if (!readyRef.current) return;
    inject('volume', Math.round(volume * 100));
  }, [volume]);

  useEffect(() => {
    if (seekNonce === 0 || !readyRef.current) return;
    inject('seek', seekTargetMs / 1000);
  }, [seekNonce, seekTargetMs]);

  if (!videoId) return null;

  const handleEmbedError = (message: string) => {
    setStatus('error');
    if (failedKeyRef.current === mountKey) return;
    failedKeyRef.current = mountKey;
    // Full song failed in the embed: fall back to the 30s preview.
    // The embed frame stays visible with this notice. (Guarded so a
    // remounted embed erroring again doesn't restart the preview.)
    if (usePlayerStore.getState().playbackMode === 'youtube') {
      setPlaybackMode('preview');
    }
    setPlaybackError(`${message} Playing the 30-second preview instead.`, {
      keepPlaying: true,
    });
  };

  const onMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data) as {
        type: string;
        state?: number;
        code?: number;
        seconds?: number;
        duration?: number;
      };
      if (msg.type === 'ready') {
        readyRef.current = true;
        setStatus('ready');
        inject('volume', Math.round(usePlayerStore.getState().volume * 100));
        if (usePlayerStore.getState().isPlaying) inject('play');
      } else if (msg.type === 'state') {
        if (msg.state === 1) {
          setStatus('ready');
          if (usePlayerStore.getState().playbackMode === 'preview') {
            // Embed is playing (recovered, or remounted in the expanded
            // player): hand playback back to it, pause the preview.
            failedKeyRef.current = '';
            setPlaybackMode('youtube', { resetPosition: false });
          }
          setPlayingFromEmbed(true);
        } else if (msg.state === 2) setPlayingFromEmbed(false);
        else if (msg.state === 0) handleEmbedEnded();
      } else if (msg.type === 'time') {
        setPositionFromEmbed(
          Math.round((msg.seconds ?? 0) * 1000),
          Math.round((msg.duration ?? 0) * 1000),
        );
      } else if (msg.type === 'error') {
        handleEmbedError(
          ERROR_MESSAGES[msg.code ?? -1] ??
            'YouTube could not play this track in the embed.',
        );
      }
    } catch {
      // Ignore non-JSON messages from the embed page.
    }
  };

  const expanded = variant === 'expanded';

  return (
    <View style={expanded ? styles.expandedFrame : styles.miniFrame}>
      <EmbedWebView
        key={mountKey}
        ref={webRef}
        source={{
          html: embedHtml(videoId, startSeconds, usePlayerStore.getState().volume),
          baseUrl: 'https://tunely-henna.vercel.app',
        }}
        style={styles.webview}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        allowsFullscreenVideo
        onMessage={onMessage}
        onLoadStart={() => {
          readyRef.current = false;
        }}
        onError={() =>
          handleEmbedError('Could not load the YouTube player. Check your connection.')
        }
      />
      {status !== 'ready' ? (
        <View style={styles.placeholder} pointerEvents="box-none">
          {status === 'loading' ? (
            <>
              <ActivityIndicator
                color={colors.accent}
                size={expanded ? 'large' : 'small'}
              />
              {expanded ? (
                <Text style={styles.placeholderText}>Loading YouTube player…</Text>
              ) : null}
            </>
          ) : (
            <>
              <Ionicons
                name="alert-circle-outline"
                size={expanded ? 28 : 16}
                color={colors.warning}
              />
              {expanded ? (
                <>
                  <Text style={styles.placeholderText}>
                    {playbackError ?? 'YouTube could not play this track here.'}
                  </Text>
                  <Pressable
                    onPress={() =>
                      void Linking.openURL(
                        `https://www.youtube.com/watch?v=${videoId}`,
                      )
                    }
                    style={styles.openButton}
                    accessibilityRole="button"
                    accessibilityLabel="Open in YouTube"
                  >
                    <Ionicons name="logo-youtube" size={16} color="#fff" />
                    <Text style={styles.openButtonText}>Open in YouTube</Text>
                  </Pressable>
                </>
              ) : null}
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  expandedFrame: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.md,
    marginBottom: spacing.xl,
    aspectRatio: 16 / 9,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#000',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  miniFrame: {
    width: 96,
    height: 54,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  webview: { flex: 1, backgroundColor: '#000' },
  placeholder: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  placeholderText: {
    ...typography.caption,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 17,
  },
  openButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.danger,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 999,
  },
  openButtonText: { ...typography.caption, color: '#fff', fontWeight: '700' },
});
