"""Lance websockify en mode threads, avec des jetons reçus sur l'entrée standard.

Le mode --libserver de websockify est le seul sans fork (donc adapté à Windows),
mais il ignore les jetons : on les rebranche ici. Commandes lues, une par ligne :
    add <jeton> <hôte> <port>
    del <jeton>
La fermeture de l'entrée standard (arrêt de VirtualMac) termine le processus.
"""
import copy
import os
import sys
import threading

from websockify.token_plugins import BasePlugin
from websockify.websocketproxy import LibProxyServer, ProxyRequestHandler


class Tokens(BasePlugin):
    def __init__(self):
        super().__init__(None)
        self.targets = {}

    def lookup(self, token):
        return self.targets.get(token)


class Handler(ProxyRequestHandler):
    def __init__(self, request, address, server):
        # websockify range la cible de chaque connexion dans l'objet serveur, commun à
        # tous les threads : sans copie, deux écrans ouverts ensemble pourraient s'échanger.
        super().__init__(request, address, copy.copy(server))


def main():
    server = LibProxyServer(Handler, listen_host="127.0.0.1", listen_port=0, heartbeat=30)
    server.daemon_threads = True
    server.unix_listen = None  # attribut attendu mais oublié par ce mode dans websockify 0.13
    server.token_plugin = tokens = Tokens()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    print("PORT", server.server_address[1], flush=True)
    for line in sys.stdin:
        cmd, token, *target = line.split()
        if cmd == "add":
            tokens.targets[token] = target
        elif cmd == "del":
            tokens.targets.pop(token, None)
        print("OK", token, flush=True)
    os._exit(0)


main()
