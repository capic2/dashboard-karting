from redis import Redis
from rq import Queue

from .config import settings


def redis_connection() -> Redis:
    return Redis.from_url(settings.redis_url, socket_connect_timeout=5, socket_timeout=5)


def render_queue() -> Queue:
    return Queue(settings.render_queue, connection=redis_connection(), default_timeout=60 * 60 * 12)


def youtube_queue() -> Queue:
    return Queue(settings.youtube_queue, connection=redis_connection(), default_timeout=60 * 60 * 6)
