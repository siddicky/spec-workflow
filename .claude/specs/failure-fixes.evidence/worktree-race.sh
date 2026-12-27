d=$(mktemp -d); cd $d; git init -q r; cd r; git -c user.name=a -c user.email=a@b commit -q --allow-empty -m x; b=$(git rev-parse HEAD)
end=$((SECONDS+45)); i=0
while [ $SECONDS -lt $end ]; do i=$((i+1))
 for l in 1 2 3 4 5 6; do ( [ "$1" = prune ] && git worktree prune 2>$d/p$i-$l; git worktree add -b b$i-$l $d/w$i-$l $b >/dev/null 2>$d/e$i-$l || { echo "exit $?: $(tr '\n' '|' <$d/e$i-$l)" >>$d/fails; } ) & done; wait
 [ $((i%40)) = 0 ] && { for w in $d/w*; do rm -rf $w; done; git worktree prune; }
done; echo "[$1] rounds $i, failed adds $(cat $d/fails 2>/dev/null | wc -l)"; sed -E 's/[0-9]+-[0-9]+/N/g' $d/fails 2>/dev/null | sort | uniq -c | head
