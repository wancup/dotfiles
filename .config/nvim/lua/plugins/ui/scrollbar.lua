return {
	"petertriho/nvim-scrollbar",
	event = { "BufReadPost", "BufNewFile" },
	keys = {
		{ "<leader>us", "<cmd>ScrollbarToggle<cr>", desc = "[U]I [S]crollbar Toggle" },
	},
	opts = {
		scrollbar = {
			hide_if_all_visible = true,
			thumb = {
				blend = 10,
				highlight = { bg = "#323232" },
			},
		},
		marks = {
			Cursor = {
				highlight = { fg = "#666666" },
			},
			GitDelete = {
				text = ".",
				highlight = "GitSignsChange",
			},
		},
		providers = {
			cursor = false,
			gitsigns = true,
		},
	},
}
