import {observer} from "mobx-react-lite";
import {useContext, useEffect, useState} from "react";
import {Box, Tab, Tabs, Typography} from "@mui/material";
import {AppStateStoreContext} from "../stores/AppStateStore.ts";
import VideoCard, {CARD_HEIGHT, CARD_WIDTH, VideoCardSkeleton} from "./VideoCard.tsx";

const HEADER_HEIGHT = 32;
const GAP = 16;
const MAX_COLUMNS = 5;

function fitCount(available: number, size: number) {
  return Math.max(0, Math.floor((available + GAP) / (size + GAP)));
}

interface RecentVideosProps {
  availableWidth: number;
  availableHeight: number;
}

const RecentVideos = observer(({availableWidth, availableHeight}: RecentVideosProps) => {
  const store = useContext(AppStateStoreContext);
  const [tab, setTab] = useState("recordings");
  const columns = Math.min(MAX_COLUMNS, fitCount(availableWidth, CARD_WIDTH));
  const rows = fitCount(availableHeight - HEADER_HEIGHT, CARD_HEIGHT);
  const limit = rows ? columns : 0;

  useEffect(() => {
    store.loadRecentVideos().catch((e) => console.error("Can't load recent videos", e));
  }, [store]);

  useEffect(() => {
    const refresh = () => {
      void store.refreshRecordings(limit);
    };
    refresh();
    if (!limit) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [store, limit]);

  if (!limit) return null;

  const recordings = store.recordings.slice(0, columns);
  const hasRecordings = store.showRecordingSkeleton || recordings.length > 0;
  const hasRecent = store.recentVideos.length > 0;
  const recentRows = fitCount(availableHeight - 2 * HEADER_HEIGHT - CARD_HEIGHT - GAP, CARD_HEIGHT);
  const showTabs = hasRecordings && hasRecent && recentRows === 0;
  const showRecordings = hasRecordings && (!showTabs || tab === "recordings");
  const videos = store.recentVideos.slice(0, columns * (showRecordings ? recentRows : rows));

  if (!showRecordings && !videos.length) return null;

  const recordingCount = store.showRecordingSkeleton ? columns : recordings.length;
  const shownColumns = Math.min(
    columns,
    Math.max(showRecordings ? recordingCount : 0, videos.length),
  );
  const grid = {display: "flex", flexWrap: "wrap", gap: `${GAP}px`};

  return (
    <Box sx={{width: shownColumns * (CARD_WIDTH + GAP) - GAP, flexShrink: 0}}>
      {showTabs && (
        <Tabs
          value={tab}
          onChange={(_, value) => setTab(value)}
          aria-label="Videos"
          variant="fullWidth"
          sx={{
            minHeight: HEADER_HEIGHT,
            "& .MuiTab-root": {
              minHeight: HEADER_HEIGHT,
              minWidth: 0,
              padding: 0,
              fontSize: 12,
              textTransform: "none",
            },
          }}
        >
          <Tab value="recordings" label="Recordings" />
          <Tab value="recent" label="Recent videos" />
        </Tabs>
      )}
      {showRecordings && (
        <>
          {!showTabs && (
            <Typography
              variant="overline"
              color="text.secondary"
              component="div"
              sx={{height: HEADER_HEIGHT}}
            >
              Recordings
            </Typography>
          )}
          <Box sx={grid}>
            {store.showRecordingSkeleton
              ? Array.from({length: columns}, (_, index) => <VideoCardSkeleton key={index} />)
              : recordings.map((video) => (
                  <VideoCard
                    key={video.path}
                    path={video.path}
                    timestamp={video.modifiedAt}
                    thumbnail={video.thumbnail}
                    loading={!video.failed}
                    disabled={store.selectNewVideoFileDisabled}
                    onOpen={() => store.openRecording(video.path)}
                  />
                ))}
          </Box>
        </>
      )}
      {videos.length > 0 && (
        <Box sx={{marginTop: showRecordings ? `${GAP}px` : 0}}>
          {!showTabs && (
            <Typography
              variant="overline"
              color="text.secondary"
              component="div"
              sx={{height: HEADER_HEIGHT}}
            >
              Recent videos
            </Typography>
          )}
          <Box sx={grid}>
            {videos.map((video) => (
              <VideoCard
                key={video.path}
                path={video.path}
                timestamp={video.openedAt}
                thumbnail={video.thumbnail}
                disabled={store.selectNewVideoFileDisabled}
                onOpen={() => store.openRecentVideo(video.path)}
                onRemove={() => store.removeRecentVideo(video.path)}
              />
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
});

export default RecentVideos;
