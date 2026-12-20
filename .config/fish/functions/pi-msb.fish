function pi-msb -d 'Run pi in the microsandbox VM for the current project'
    set -l cwd (pwd -P)
    set -l root (command git rev-parse --show-toplevel 2>/dev/null); or set root "$cwd"
    set -l name (path basename -- "$root")
    if test "$cwd" != "$root"
        set -l relative_cwd (string replace -- "$root" '' "$cwd" | string trim --left --chars / | string replace --all -- / -)
        set name "$name"__"$relative_cwd"
    end

    set -l sandboxes (command msb --local list --quiet); or return $status
    set -l running (command msb --local list --quiet --running); or return $status

    if not contains -- "$name" $sandboxes
        set -l dotfiles (path resolve (path dirname (status filename))/../../..)
        set -l image pi-msb:local
        if not command msb image inspect "$image" >/dev/null 2>&1
            printf 'Build the pi-msb image first: bash "%s/microsandbox/build.sh"\n' "$dotfiles" >&2
            return 1
        end

        set -l vm_dotfiles /mnt/pi-msb/dotfiles
        set -l create_options --name "$name" \
            --pull never \
            --idle-timeout 60m \
            --quiet \
            --secret 'GH_TOKEN:headers=authorization@api.github.com' \
            --mount-dir "$root:$root:rw" \
            --mount-dir "$dotfiles:$vm_dotfiles:ro" \
            --mount-dir "$dotfiles/.pi/agent:$vm_dotfiles/.pi/agent:rw"
        if test -f "$root/.git"
            set -l git_dir (command git rev-parse --path-format=absolute --git-common-dir); or return $status
            set -a create_options --mount-dir "$git_dir:$git_dir:rw"
        end
        set -l gh_token (__pi_msb_gh_token); or return $status
        GH_TOKEN="$gh_token" command msb --local create $create_options "$image"; or return $status
    else if not contains -- "$name" $running
        set -l gh_token (__pi_msb_gh_token); or return $status
        GH_TOKEN="$gh_token" command msb --local start --quiet "$name"; or return $status
    end

    set -l exec_options --quiet --workdir "$cwd"
    if isatty stdin; and isatty stdout
        set -a exec_options --tty --env "TERM=$TERM"
    else
        set -a exec_options --stream
    end
    command msb --local exec $exec_options "$name" -- pi $argv
end

function __pi_msb_gh_token
    command gh auth token --hostname github.com
end
