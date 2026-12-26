#!/bin/sh
set -eu
awk '/^nameserver/{printf "resolver %s valid=10s ipv6=off;\n", ($2 ~ /:/ ? "[" $2 "]" : $2); exit}' /etc/resolv.conf > /tmp/resolver.conf
sed "s/@DOMAIN@/${PRC_DOMAIN:?}/" /etc/nginx/nginx.conf > /tmp/nginx.conf
exec nginx -c /tmp/nginx.conf -g 'daemon off;'
