
/* eslint-disable react-hooks/exhaustive-deps */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useState, useEffect } from "react";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/lib/supabase";
import { useToast } from "@/hooks/use-toast";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";

interface FeaturedWorksModalProps {
	isOpen: boolean;
	onClose: () => void;
}

export function FeaturedWorksModal({
	isOpen,
	onClose,
}: FeaturedWorksModalProps) {
	const [works, setWorks] = useState<any[]>([]);
	const [selectedWorks, setSelectedWorks] = useState<any[]>([]);
	const [isLoading, setIsLoading] = useState<boolean>(false);
	const { toast } = useToast();
	const [allWorks, setAllWorks] = useState<any[]>([]);
	const [searchQuery, setSearchQuery] = useState("");

	useEffect(() => {
		if (isOpen) {
			fetchLatestWorks();
			loadSelectedWorksFromSupabase();
		}
	}, [isOpen]);

	const fetchLatestWorks = async () => {
		try {
			setIsLoading(true);
			const { data, error } = await supabase
				.from("works")
				.select("*")
				.order("created_at", { ascending: false });

			if (error) throw error;
			setAllWorks(data || []);
			setWorks((data || []).slice(0, 10));
		} catch (error) {
			toast({
				title: "Error",
				description: "Failed to load works",
				variant: "destructive",
			});
		} finally {
			setIsLoading(false);
		}
	};

	useEffect(() => {
		if (searchQuery.trim() === "") {
			setWorks(allWorks.slice(0, 10));
		} else {
			const filtered = allWorks.filter((work) =>
				work.title.toLowerCase().includes(searchQuery.toLowerCase())
			);
			setWorks(filtered);
		}
	}, [searchQuery, allWorks]);

	const loadSelectedWorksFromSupabase = async () => {
		try {
			const { data: brandRows, error } = await supabase
				.from("brands")
				.select("name, order")
				.eq("selected", true)
				.order("order");

			if (error) throw error;
			if (!brandRows?.length) return;

			const titles = brandRows.map((b) => b.name);

			const { data: matchingWorks, error: worksError } = await supabase
				.from("works")
				.select("*")
				.in("title", titles);

			if (worksError) throw worksError;

			const orderedWorks = titles
				.map((title) => matchingWorks.find((w) => w.title === title))
				.filter(Boolean);

			setSelectedWorks(orderedWorks);
		} catch (e) {
			console.error("Failed to load featured works from Supabase", e);
		}
	};

	const handleSelectionChange = (work: any, checked: boolean) => {
		setSelectedWorks((prev) => {
			const alreadySelected = prev.find((w) => w.id === work.id);
			if (checked && !alreadySelected && prev.length < 8) {
				return [...prev, work];
			} else {
				return prev.filter((w) => w.id !== work.id);
			}
		});
	};

	const handleSaveChanges = async () => {
		try {
			const { error: deleteError } = await supabase
				.from("brands")
				.delete()
				.eq("selected", true);

			if (deleteError) throw deleteError;

			const inserts = selectedWorks.map((work, index) => ({
				name: work.title,
				order: index + 1,
				selected: true,
				created_at: new Date().toISOString(),
			}));

			const { error: insertError } = await supabase
				.from("brands")
				.insert(inserts);

			if (insertError) throw insertError;

			toast({
				title: "Success",
				description: "Featured works updated successfully",
			});

			onClose();
		} catch (error) {
			console.error(error);
			toast({
				title: "Error",
				description: "Failed to save changes",
				variant: "destructive",
			});
		}
	};

	const handleMoveUp = (index: number) => {
		if (index === 0) return;
		const newWorks = [...selectedWorks];
		[newWorks[index - 1], newWorks[index]] = [
			newWorks[index],
			newWorks[index - 1],
		];
		setSelectedWorks(newWorks);
	};

	const handleMoveDown = (index: number) => {
		if (index === selectedWorks.length - 1) return;
		const newWorks = [...selectedWorks];
		[newWorks[index + 1], newWorks[index]] = [
			newWorks[index],
			newWorks[index + 1],
		];
		setSelectedWorks(newWorks);
	};

	return (
		<Dialog open={isOpen} onOpenChange={onClose}>
			<DialogContent className="bg-white text-[#151D48]">
				<DialogHeader>
					<DialogTitle>Manage Featured Works</DialogTitle>
				</DialogHeader>

				<div className="space-y-6 mt-10">
					<input
						type="text"
						value={searchQuery}
						onChange={(e) => setSearchQuery(e.target.value)}
						placeholder="Search works..."
						className="w-full border border-gray-300 rounded-md px-4 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
					/>

{allWorks.length === 0 ? (
	<p className="text-center py-4 text-gray-400">No works found</p>
) : (
	<div className="space-y-2 max-h-96 overflow-y-auto pr-2">
		{[...selectedWorks, ...allWorks.filter(w => !selectedWorks.some(s => s.id === w.id))]
			.filter(work =>
				work.title.toLowerCase().includes(searchQuery.toLowerCase())
			)
			.map((work) => {
				const isSelected = selectedWorks.some((w) => w.id === work.id);
				const index = selectedWorks.findIndex((w) => w.id === work.id);

				return (
					<div
						key={work.id}
						className="bg-[#D9D9D9] p-3 rounded-md flex items-center justify-between"
					>
						<div className="flex items-center gap-2 cursor-pointer">
							<Checkbox
								id={`work-${work.id}`}
								checked={isSelected}
								onCheckedChange={(checked) =>
									handleSelectionChange(work, !!checked)
								}
							/>
							<span>{work.title}</span>
						</div>
						{isSelected && (
							<div className="flex items-center gap-1.5">
								{/* Explicit colours and borders rather than a variant: these
								    used to ask for a "destructive" variant this Button does
								    not define, so the lookup returned nothing and the
								    controls rendered with no fill, no border and inherited
								    colour, invisible on the grey row. */}
								<button
									type="button"
									onClick={() => handleMoveUp(index)}
									disabled={isLoading || index === 0}
									aria-label={`Move ${work.title} up`}
									title="Move up"
									className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-300 bg-white text-[#07133B] shadow-sm transition hover:border-[#0A4FE8] hover:bg-blue-50 hover:text-[#0A4FE8] disabled:cursor-not-allowed disabled:opacity-40"
								>
									<ArrowUp className="h-4 w-4" strokeWidth={2.4} />
								</button>
								<button
									type="button"
									onClick={() => handleMoveDown(index)}
									disabled={isLoading || index === selectedWorks.length - 1}
									aria-label={`Move ${work.title} down`}
									title="Move down"
									className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-300 bg-white text-[#07133B] shadow-sm transition hover:border-[#0A4FE8] hover:bg-blue-50 hover:text-[#0A4FE8] disabled:cursor-not-allowed disabled:opacity-40"
								>
									<ArrowDown className="h-4 w-4" strokeWidth={2.4} />
								</button>
								<button
									type="button"
									onClick={() => handleSelectionChange(work, false)}
									disabled={isLoading}
									aria-label={`Remove ${work.title} from featured works`}
									title="Remove from featured"
									className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-300 bg-white text-slate-500 shadow-sm transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-40"
								>
									<Trash2 className="h-4 w-4" strokeWidth={2.2} />
								</button>
								{/* Where it sits in the running order, so the buttons have
								    something to move against. */}
								<span className="ml-0.5 w-6 shrink-0 text-right text-xs font-semibold tabular-nums text-slate-500">
									{index + 1}
								</span>
							</div>
						)}
					</div>
				);
			})}
	</div>
)}
</div>
				<DialogFooter className="mt-10 mb-5">
					<Button
						type="button"
						variant="outline"
						onClick={onClose}
						className="bg-transparent rounded-lg border-[#072056] hover:bg-blue-50 cursor-pointer"
					>
						Cancel
					</Button>
					<Button
						type="button"
						onClick={handleSaveChanges}
						className="bg-[#0A4FE8] text-white rounded-lg hover:scale-105 cursor-pointer"
					>
						Save Changes
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
