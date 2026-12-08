import sys
import socket

from rq import Worker

from .config import settings
from .queueing import redis_connection


def main() -> None:
    queues = sys.argv[1:] or [settings.render_queue, settings.youtube_queue]
    worker = Worker(
        queues,
        connection=redis_connection(),
        name=f"karting-worker-{socket.gethostname()}",
    )
    worker.work(with_scheduler=False)


if __name__ == "__main__":
    main()
