# Gunicorn settings. Loaded automatically when gunicorn is started from this folder.
# Hides the gunicorn version from the "Server" response header (ZAP: version disclosure).
import gunicorn

gunicorn.SERVER = "webserver"
