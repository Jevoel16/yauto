import { loadConfig } from './config.ts';
import { AppError } from './errors.ts';
import { runAuthFlow } from './auth/oauth.ts';
import { connectFacebook } from './facebook/auth.ts';
import { postNext, removeFromPage, removePost, retryPost, showPage } from './services/post-next.ts';
import { uploadNext } from './services/upload-next.ts';
import { retryItem, showProgress, showQueue } from './services/report.ts';
import { cutShort } from './services/cut-short.ts';
import { makeSubtitles } from './services/make-subtitles.ts';
import { runTopics } from './services/topics.ts';
import { startDashboard } from './web/server.ts';

const HELP = `Yauto

Usage: npm run dev -- <command>

Commands:
  auth                       Sign in to YouTube (once)
  dashboard                  Open the queue and progress in your browser
  upload                     Upload the next video, and delete ones YouTube has processed
  queue                      List the queue and each video's status
  retry <video>              Put a video that failed 3 times back in the queue
  facebook-auth              Connect your Facebook Page (once)
  facebook                   Post the next video to your Facebook Page
  facebook-retry <video>     Let a video that failed on Facebook be sent again
  facebook-list              List the videos on your Facebook Page, with their ids
  facebook-remove <video>    Delete a video from your Facebook Page, or keep it from going there.
                             Takes a queued video's name or an id from facebook-list
  subtitles [video]          Write subtitles from the speech in queued videos
  status                     Show progress toward monetization
  shorts <video> <start> <end>
                             Cut a vertical Short (e.g. shorts ep1.mp4 1:20 2:05)
  topics [action]            The overnight video list. Without an action, shows it`;

const log = (line: string) => console.log(line);

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (!command || command === 'help' || command === '--help') {
    log(HELP);
    return;
  }

  const config = loadConfig();
  switch (command) {
    case 'auth':
      return runAuthFlow(config, log);
    case 'upload':
      return uploadNext(config, log);
    case 'queue':
      return showQueue(config, log);
    case 'retry':
      if (!rest[0]) throw new AppError('Usage: retry <video file name>');
      return retryItem(config, rest[0], log);
    case 'facebook-auth':
      return connectFacebook(config, log);
    case 'facebook':
      return postNext(config, log);
    case 'facebook-retry':
      if (!rest[0]) throw new AppError('Usage: facebook-retry <video file name>');
      return retryPost(config, rest[0], log);
    case 'facebook-list':
      return showPage(config, log);
    case 'facebook-remove':
      if (!rest[0]) throw new AppError('Usage: facebook-remove <video file name or id>');
      if (/^\d+$/.test(rest[0])) return removeFromPage(config, rest[0], log);
      return removePost(config, rest[0], log);
    case 'subtitles':
      return makeSubtitles(config, rest[0], log);
    case 'dashboard':
      return startDashboard(config, log);
    case 'status':
      return showProgress(config, log);
    case 'shorts': {
      const [video, start, end] = rest;
      if (!video || !start || !end) throw new AppError('Usage: shorts <video> <start> <end>');
      return cutShort(config, video, start, end, log);
    }
    case 'topics':
      return runTopics(config, rest, log);
    default:
      throw new AppError(`Unknown command "${command}".\n\n${HELP}`);
  }
}

// The one place errors are reported. AppErrors are written for the user; anything else is a bug.
main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof AppError) console.error(error.message);
  else console.error('Unexpected error:', error);
  process.exitCode = 1;
});
