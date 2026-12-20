import { useEffect, useRef, type ComponentType } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { colors, spacing } from '@/theme/tokens';

/**
 * Official YouTube IFrame embed player, mounted once at the root so
 * playback survives navigation. It is always VISIBLE: expanded (16:9)
 * on the player screen, and as a small visible video in the mini-player
 * area elsewhere. No stream extraction — playback is YouTube's own embed.
 */

function embedHtml(videoId: string): string {
  const safeId = videoId.replace(/[^A-Za-z0-9_-]/g, '');
  return `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<style>html,body{margin:0;padding:0;background:#000;height:100%;overflow:hidden}
#player{position:absolute;inset:0;width:100%;height:100%}</style></head>
<body><div id="player"></div>
<script src="https://www.youtube.com/iframe_api"></script>
<script>
var player=null, timer=null;
function post(obj){ if(window.ReactNativeWebView){ window.ReactNativeWebView.postMessage(JSON.stringify(obj)); } }
function onYouTubeIframeAPIReady(){
  player=new YT.Player('player',{
    videoId:${JSON.stringify(safeId)},
    playerVars:{autoplay:1,playsinline:1,rel:0,controls:1,fs:1,iv_load_policy:3},
    events:{
      onReady:function(e){ post({type:'ready'}); e.target.playVideo(); startTimer(); },
      onStateChange:function(e){ post({type:'state',state:e.data}); },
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
  if(cmd==='play') player.playVideo();
  else if(cmd==='pause') player.pauseVideo();
  else if(cmd==='seek') player.seekTo(arg,true);
};
</script></body></html>`;
}

// react-native-webview's bundled types clash with RN 0.88's JSX types.
const EmbedWebView = WebView as unknown as ComponentType<
  Record<string, unknown>
>;

const ERROR_MESSAGES: Record<number, string> = {
  2: 'Invalid video. Try another track.',
  5: 'YouTube player error. Try again or open in YouTube.',
  100: 'This video is unavailable or private.',
  101: 'The owner disabled embedding for this video. Open it in YouTube instead.',
  150: 'The owner disabled embedding for this video. Open it in YouTube instead.',
};

export function YouTubeEmbedPlayer() {
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const expanded = usePlayerStore((s) => s.playerExpanded);
  const playbackNonce = usePlayerStore((s) => s.playbackNonce);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekTargetMs = usePlayerStore((s) => s.seekTargetMs);
  const setPlayingFromEmbed = usePlayerStore((s) => s.setPlayingFromEmbed);
  const setPositionFromEmbed = usePlayerStore((s) => s.setPositionFromEmbed);
  const setPlaybackError = usePlayerStore((s) => s.setPlaybackError);
  const handleEmbedEnded = usePlayerStore((s) => s.handleEmbedEnded);

  const webRef = useRef<{ injectJavaScript: (js: string) => void } | null>(null);
  const readyRef = useRef(false);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const videoId =
    currentTrack?.source === 'youtube' ? currentTrack.id : null;

  const inject = (cmd: string, arg = 0) => {
    webRef.current?.injectJavaScript(
      `window.__tunelyCmd && window.__tunelyCmd(${JSON.stringify(cmd)}, ${arg}); true;`,
    );
  };

  // Play/pause from app controls (player screen + mini-player).
  useEffect(() => {
    if (!videoId || !readyRef.current) return;
    inject(isPlaying ? 'play' : 'pause');
  }, [isPlaying, videoId]);

  useEffect(() => {
    if (seekNonce === 0 || !readyRef.current) return;
    inject('seek', seekTargetMs / 1000);
  }, [seekNonce, seekTargetMs]);

  if (!videoId) return null;

  const expandedWidth = width - spacing.lg * 2;
  const frame = expanded
    ? {
        top: insets.top + 64,
        left: spacing.lg,
        width: expandedWidth,
        height: (expandedWidth * 9) / 16,
        borderRadius: 16,
      }
    : {
        // Visible mini video sitting inside the mini-player bar area.
        bottom: 62 + insets.bottom + spacing.sm + 9,
        left: spacing.md + spacing.sm + 2,
        width: 72,
        height: 40,
        borderRadius: 8,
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
        if (usePlayerStore.getState().isPlaying) inject('play');
      } else if (msg.type === 'state') {
        if (msg.state === 1) setPlayingFromEmbed(true);
        else if (msg.state === 2) setPlayingFromEmbed(false);
        else if (msg.state === 0) handleEmbedEnded();
      } else if (msg.type === 'time') {
        setPositionFromEmbed(
          Math.round((msg.seconds ?? 0) * 1000),
          Math.round((msg.duration ?? 0) * 1000),
        );
      } else if (msg.type === 'error') {
        setPlaybackError(
          ERROR_MESSAGES[msg.code ?? -1] ??
            'YouTube could not play this track in the embed.',
        );
      }
    } catch {
      // Ignore non-JSON messages from the embed page.
    }
  };

  return (
    <View style={[styles.frame, frame]} pointerEvents="auto">
      <EmbedWebView
        key={`${videoId}-${playbackNonce}`}
        ref={webRef}
        source={{
          html: embedHtml(videoId),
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
          setPlaybackError('Could not load the YouTube player. Check your connection.')
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    position: 'absolute',
    zIndex: 60,
    elevation: 24,
    overflow: 'hidden',
    backgroundColor: '#000',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
  },
  webview: { flex: 1, backgroundColor: '#000' },
});
