function dev-msb -d 'Open a shell or run a command in the current project Microsandbox VM'
    set -l cwd (pwd -P)
    set -l root (command git rev-parse --show-toplevel 2>/dev/null); or set root "$cwd"
    set -l name (path basename -- "$root")
    if test "$cwd" != "$root"
        set -l relative_cwd (string replace -- "$root" '' "$cwd" | string trim --left --chars / | string replace --all -- / -)
        set name "$name"__"$relative_cwd"
    end

    set -l signing_socket "$XDG_STATE_HOME/dev-msb/signing-agent.sock"
    set -l signing_port 41822
    set -l vm_signing_socket /run/dev-msb-signing.sock
    set -l signing_key (__dev_msb_prepare_signing_agent "$signing_socket"); or return $status
    set -l sandboxes (command msb --local list --quiet); or return $status
    set -l running (command msb --local list --quiet --running); or return $status

    if not contains -- "$name" $sandboxes
        set -l dotfiles (path resolve (path dirname (status filename))/../../..)
        set -l image dev-msb:local
        if not command msb image inspect "$image" >/dev/null 2>&1
            printf 'Build the dev-msb image first: bash "%s/microsandbox/build.sh"\n' "$dotfiles" >&2
            return 1
        end

        set -l vm_dotfiles /mnt/dev-msb/dotfiles
        set -l create_options --name "$name" \
            --cpus 4 \
            --memory 12G \
            --pull never \
            --idle-timeout 60m \
            --quiet \
            --secret 'GH_TOKEN:headers=authorization@api.github.com' \
            --vsock "$signing_socket:$signing_port" \
            --mount-dir "$root:$root:rw" \
            --mount-dir "$dotfiles:$vm_dotfiles:ro" \
            --mount-dir "$dotfiles/.pi/agent:$vm_dotfiles/.pi/agent:rw"
        if test -f "$root/.git"
            set -l git_dir (command git rev-parse --path-format=absolute --git-common-dir); or return $status
            set -a create_options --mount-dir "$git_dir:$git_dir:rw"
        end
        set -l node_modules_options (__dev_msb_node_modules_mount_options "$root"); or return $status
        set -a create_options $node_modules_options
        set -l gh_token (__dev_msb_gh_token); or return $status
        GH_TOKEN="$gh_token" command msb --local create $create_options "$image"; or return $status
        __dev_msb_start_signing_relay "$name" "$vm_signing_socket" "$signing_port"; or return $status
        __dev_msb_set_git_identity "$name"; or return $status
    else if not contains -- "$name" $running
        set -l gh_token (__dev_msb_gh_token); or return $status
        GH_TOKEN="$gh_token" command msb --local start --quiet "$name"; or return $status
        __dev_msb_start_signing_relay "$name" "$vm_signing_socket" "$signing_port"; or return $status
    end

    set -l exec_options --quiet \
        --workdir "$cwd" \
        --env PI_EXECUTION_ENV=microsandbox \
        --env "SSH_AUTH_SOCK=$vm_signing_socket" \
        --env GIT_CONFIG_COUNT=3 \
        --env GIT_CONFIG_KEY_0=commit.gpgsign --env GIT_CONFIG_VALUE_0=true \
        --env GIT_CONFIG_KEY_1=gpg.format --env GIT_CONFIG_VALUE_1=ssh \
        --env GIT_CONFIG_KEY_2=user.signingkey --env "GIT_CONFIG_VALUE_2=key::$signing_key"
    set -l io_mode --stream
    if isatty stdin; and isatty stdout
        set io_mode --tty
        set -a exec_options --env "TERM=$TERM"
    end
    command msb --local exec $exec_options $io_mode "$name" -- $argv
end

function __dev_msb_node_modules_mount_options --argument-names root
    # Keep host and VM installs from sharing incompatible native binaries.
    command find "$root" \( -name .git -o -name node_modules \) -prune -o -name package.json -print0 |
        while read --null --local package_file
            test -f "$package_file"; or continue
            set -l package_dir (path dirname -- "$package_file")
            printf '%s\0' --mount-owned "$package_dir/node_modules"
        end | string split0
    return $pipestatus[1]
end

function __dev_msb_prepare_signing_agent --argument-names signing_socket
    set -lx SSH_AUTH_SOCK "$signing_socket"
    set -l signing_keys (command ssh-add -L 2>/dev/null)
    set -l agent_status $status
    if test $agent_status -ne 0
        if test -z "$DEV_MSB_SIGNING_KEY_PATH"
            printf 'dev-msb: set DEV_MSB_SIGNING_KEY_PATH to the host private signing key\n' >&2
            return 1
        end
        # ssh-add exits with 2 when it cannot contact the agent.
        if test $agent_status -eq 2
            command mkdir -p -m 700 (path dirname -- "$signing_socket"); or return $status
            command ssh-agent -a "$signing_socket" >/dev/null; or return $status
        end
        command ssh-add -k -- "$DEV_MSB_SIGNING_KEY_PATH" >&2; or return $status
        set signing_keys (command ssh-add -L); or return $status
    end
    if test (count $signing_keys) -ne 1
        printf 'dev-msb: the signing agent at %s must contain exactly one key\n' "$signing_socket" >&2
        return 1
    end
    printf '%s\n' "$signing_keys"
end

function __dev_msb_start_signing_relay --argument-names name vm_signing_socket signing_port
    command msb --local exec \
        --quiet \
        --detach \
        --no-stdin "$name" -- socat "UNIX-LISTEN:$vm_signing_socket,unlink-early,fork,mode=0600" "VSOCK-CONNECT:2:$signing_port" >/dev/null
end

function __dev_msb_set_git_identity --argument-names name
    for key in user.name user.email
        set -l value (command git config --get "$key"); or continue
        command msb --local exec \
            --quiet \
            --no-stdin "$name" -- git config --file /root/.gitconfig -- "$key" "$value"; or return $status
    end
    return 0
end

function __dev_msb_gh_token
    command gh auth token --hostname github.com
end
