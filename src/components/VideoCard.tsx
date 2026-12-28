import {observer} from "mobx-react-lite";
import {
  Box,
  Card,
  CardActionArea,
  CardContent,
  CardMedia,
  IconButton,
  Skeleton,
  Tooltip,
  Typography,
} from "@mui/material";
import MovieIcon from "@mui/icons-material/Movie";
import CloseIcon from "@mui/icons-material/Close";

export const CARD_WIDTH = 180;
export const CARD_HEIGHT = 160;
const THUMBNAIL_HEIGHT = 101;

interface VideoCardProps {
  path: string;
  timestamp: number;
  thumbnail?: string | null;
  loading?: boolean;
  disabled: boolean;
  onOpen: () => void;
  onRemove?: () => void;
}

export const VideoCardSkeleton = observer(function VideoCardSkeleton() {
  return <Skeleton animation="wave" variant="rounded" width={CARD_WIDTH} height={CARD_HEIGHT} />;
});

const VideoCard = observer(function VideoCard({
  path,
  timestamp,
  thumbnail,
  loading,
  disabled,
  onOpen,
  onRemove,
}: VideoCardProps) {
  return (
    <Tooltip title={path} enterDelay={600}>
      <Card
        sx={{
          width: CARD_WIDTH,
          height: CARD_HEIGHT,
          position: "relative",
          "&:hover .remove-recent, & .remove-recent:focus-visible": {opacity: 1},
        }}
      >
        <CardActionArea
          onClick={onOpen}
          disabled={disabled}
          sx={{
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
          }}
        >
          {thumbnail ? (
            <CardMedia
              component="img"
              image={thumbnail}
              alt=""
              sx={{height: THUMBNAIL_HEIGHT, objectFit: "cover"}}
            />
          ) : loading ? (
            <Skeleton animation="wave" variant="rectangular" height={THUMBNAIL_HEIGHT} />
          ) : (
            <Box
              sx={{
                height: THUMBNAIL_HEIGHT,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                bgcolor: "action.hover",
              }}
            >
              <MovieIcon sx={{fontSize: 48, fill: "gray"}} />
            </Box>
          )}
          <CardContent sx={{flex: 1, padding: 1, "&:last-child": {paddingBottom: 1}}}>
            <Typography variant="body2" noWrap>
              {path.split(/[\\/]/).pop() || path}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div">
              {new Date(timestamp).toLocaleString(undefined, {
                dateStyle: "short",
                timeStyle: "short",
              })}
            </Typography>
          </CardContent>
        </CardActionArea>
        {onRemove && (
          <IconButton
            className="remove-recent"
            size="small"
            aria-label="Remove from recent videos"
            onClick={onRemove}
            sx={{
              position: "absolute",
              top: 4,
              right: 4,
              opacity: 0,
              transition: "opacity 150ms",
              bgcolor: "rgba(0, 0, 0, 0.6)",
              "&:hover": {bgcolor: "rgba(0, 0, 0, 0.8)"},
            }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        )}
      </Card>
    </Tooltip>
  );
});

export default VideoCard;
